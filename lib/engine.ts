/**
 * Context War engine.
 *
 * Hybrid design:
 *  1. A deterministic rule engine that understands authority ordering
 *     (final policy > draft, official correction > earlier record,
 *     official record > message/claim), extracts the governing
 *     requirements and the student's facts, and constructs the
 *     *smallest* evidence set that proves the decision.
 *  2. An optional LLM rescue path (OpenAI-compatible, env-configured)
 *     used only when the deterministic parser cannot resolve a case.
 *  3. A validator + evidence minimizer so an invalid response
 *     (duplicate / unknown / >5 IDs) can never leave the system.
 */

export type Decision = "eligible" | "ineligible" | "insufficient_info";

export interface Doc {
  id: string;
  text: string;
}

export interface Verdict {
  decision: Decision;
  evidence: string[];
  explanation: string;
  source: "deterministic" | "llm" | "fallback";
}

/* ------------------------------------------------------------------ */
/* Document classification                                             */
/* ------------------------------------------------------------------ */

type DocKind = "final_policy" | "draft_policy" | "correction" | "record" | "message" | "other";

interface Classified extends Doc {
  kind: DocKind;
  /** Higher wins when two documents state the same fact. */
  authority: number;
}

const RE = {
  draft: /\b(draft|proposed|tentative|preliminary|not final|for discussion)\b/i,
  policy:
    /\b(policy|eligibility|eligible|criteria|requires?|requirement|minimum|cut-?off|drive)\b/i,
  correction:
    /\b(correction|corrected|amend(ed|ment)?|supersede[sd]?|errata|revised record|rectified|updated record)\b/i,
  message:
    /\b(message|chat|whatsapp|friend|classmate|claims?|claimed|heard|rumou?r|someone said|student says|post(ed)? (on|in))\b/i,
  official:
    /\b(official|registrar|transcript|certificate|portal|university|college office|placement office|record)\b/i,
};

function classify(doc: Doc): Classified {
  const t = doc.text;
  // A message/claim is never a policy, even if it quotes numbers.
  if (RE.message.test(t) && !RE.official.test(t) && !/\bpolicy\b/i.test(t))
    return { ...doc, kind: "message", authority: 0 };
  // A draft/proposed correction ("Draft correction (not final, for
  // discussion): …") never overrides an official record. Classifying
  // it with drafts keeps it out of fact resolution entirely, while a
  // genuine official correction (which merely mentions a draft entry)
  // still wins below.
  if (
    /\b(draft|proposed|tentative|preliminary)\s+correction\b/i.test(t) ||
    /\bcorrection\b[^.]{0,40}\b(not final|for discussion)\b/i.test(t)
  )
    return { ...doc, kind: "draft_policy", authority: 1 };
  const looksPolicy =
    /\b(policy|requires?|criteria|minimum|at least|cut-?off)\b/i.test(t) &&
    extractRequirements(t).length > 0;
  if (looksPolicy && RE.draft.test(t))
    return { ...doc, kind: "draft_policy", authority: 1 };
  if (looksPolicy) return { ...doc, kind: "final_policy", authority: 3 };
  if (RE.correction.test(t)) return { ...doc, kind: "correction", authority: 4 };
  if (RE.official.test(t)) return { ...doc, kind: "record", authority: 3 };
  return { ...doc, kind: "other", authority: 2 };
}

/* ------------------------------------------------------------------ */
/* Requirement + fact extraction                                       */
/* ------------------------------------------------------------------ */

type FactKey = "cgpa" | "backlogs" | "attendance" | "pct10" | "pct12" | "gradYear" | "pct";

interface Requirement {
  key: FactKey;
  /** cgpa/attendance: minimum allowed. backlogs: maximum allowed. */
  threshold: number;
  label: string;
  /** True for "CGPA above 7.0" / "> 7.0": exactly at threshold fails.
   *  "at least 7.0", "7.0 or above" and "≥ 7.0" are not strict. */
  strict?: boolean;
}

function num(s: string | undefined): number | null {
  if (!s) return null;
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

export function extractRequirements(text: string): Requirement[] {
  const reqs: Requirement[] = [];
  const t = text.toLowerCase();

  const cgpa =
    num(t.match(/(?:cgpa|gpa)[^0-9]{0,40}?(?:at least|minimum|min\.?|>=|≥|above|of)?\s*(\d+(?:\.\d+)?)/)?.[1]) ??
    num(t.match(/(?:at least|minimum|min\.?|>=|≥)\s*(\d+(?:\.\d+)?)\s*(?:cgpa|gpa)/)?.[1]);
  const cgpaWord = t.match(/(?:cgpa|gpa)[^0-9]{0,30}?\b(six|seven|eight|nine)\b/)?.[1];
  const cgpaFinal = cgpa ?? (cgpaWord ? { six: 6, seven: 7, eight: 8, nine: 9 }[cgpaWord] ?? null : null);
  if (cgpaFinal !== null && cgpaFinal > 0 && cgpaFinal <= 10) {
    // Strict only when the comparator precedes the number ("above
    // 7.0", "> 7.0"); "7.0 or above" / "at least 7.0" stay inclusive.
    const strictAt = num(
      t.match(/(?:cgpa|gpa)[^0-9]{0,30}?\b(?:above|more than|greater than|over|exceeds?|exceeding)\s*(\d+(?:\.\d+)?)/)?.[1] ??
        t.match(/(?:cgpa|gpa)\s*>\s*(\d+(?:\.\d+)?)/)?.[1] ??
        t.match(/\b(?:above|more than|greater than)\s*(\d+(?:\.\d+)?)\s*(?:cgpa|gpa)\b/)?.[1],
    );
    const strict = strictAt !== null && strictAt === cgpaFinal;
    reqs.push({
      key: "cgpa",
      threshold: cgpaFinal,
      label: strict ? `CGPA above ${cgpaFinal}` : `CGPA at least ${cgpaFinal}`,
      strict,
    });
  }

  if (/\b(zero|no|nil)\s+(active\s+)?backlogs?\b/.test(t) || /backlogs?\s*[:=]?\s*(zero|none|nil|0)\b/.test(t))
    reqs.push({ key: "backlogs", threshold: 0, label: "zero active backlogs" });
  else {
    const max = num(
      t.match(/(?:at most|maximum|max\.?|up to|no more than)\s*(\d+)\s*(?:active\s+)?backlogs?/)?.[1],
    );
    if (max !== null)
      reqs.push({ key: "backlogs", threshold: max, label: `at most ${max} active backlog(s)` });
  }

  const att =
    num(t.match(/attendance[^0-9]{0,30}?(?:at least|minimum|min\.?|>=|≥|of)?\s*(\d+(?:\.\d+)?)\s*%/)?.[1]) ??
    num(t.match(/(?:at least|minimum|min\.?|>=|≥)\s*(\d+(?:\.\d+)?)\s*%\s*attendance/)?.[1]);
  if (att !== null && att > 0 && att <= 100)
    reqs.push({ key: "attendance", threshold: att, label: `attendance at least ${att}%` });

  for (const [key, cls] of [["pct10", "10"], ["pct12", "12"]] as const) {
    const pct =
      num(t.match(new RegExp(`(?:class|grade)\\s*${cls}[^0-9]{0,40}?(\\d+(?:\\.\\d+)?)\\s*%`))?.[1]) ??
      num(t.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*%[^.]{0,30}?(?:class|grade)\\s*${cls}`))?.[1]);
    if (pct !== null && pct > 0 && pct <= 100)
      reqs.push({ key, threshold: pct, label: `Class ${cls} at least ${pct}%` });
  }

  // Generic aggregate percentage — only when no Class 10/12 rule already
  // covers the percentage, so the same number is never required twice.
  if (!reqs.some((r) => r.key === "pct10" || r.key === "pct12")) {
    const agg =
      num(t.match(/(?:aggregate|overall|percentage|marks)[^0-9]{0,30}?(?:at least|minimum|min\.?|>=|≥|of)?\s*(\d+(?:\.\d+)?)\s*%/)?.[1]) ??
      num(t.match(/(?:at least|minimum|min\.?|>=|≥)\s*(\d+(?:\.\d+)?)\s*%\s*(?:aggregate|overall|marks)/)?.[1]);
    if (agg !== null && agg > 0 && agg <= 100)
      reqs.push({ key: "pct", threshold: agg, label: `aggregate at least ${agg}%` });
  }

  const year = num(
    t.match(/(?:graduat\w*|batch of|class of|passing out)[^0-9]{0,20}?(20\d{2})/)?.[1] ??
      t.match(/(20\d{2})\s*(?:batch|graduat\w*)/)?.[1],
  );
  if (year !== null)
    reqs.push({ key: "gradYear", threshold: year, label: `graduating in ${year}` });

  return reqs;
}

/** Extract a student's fact value from a non-policy document. */
function extractFact(text: string, key: FactKey): number | null {
  const t = text.toLowerCase();
  if (key === "cgpa") {
    // "recorded as 7.6; corrected to 6.8" — the corrected value wins,
    // not the first number after the word CGPA.
    const corrected = num(
      t.match(/(?:corrected|revised|amended|rectified)\s+to\s*(\d+(?:\.\d+)?)/)?.[1],
    );
    if (corrected !== null && corrected > 0 && corrected <= 10) return corrected;
    const v =
      num(t.match(/(?:cgpa|gpa)[^0-9]{0,30}?(\d+(?:\.\d+)?)/)?.[1]) ??
      num(t.match(/(\d+(?:\.\d+)?)\s*(?:cgpa|gpa)\b/)?.[1]);
    return v !== null && v > 0 && v <= 10 ? v : null;
  }
  if (key === "backlogs") {
    // Collect every explicit mention and let the LAST one win: the
    // current state is stated last ("had no active backlogs
    // originally, but now has 1 active backlog" → 1; "had 1 active
    // backlog, cleared …; now has no active backlogs" → 0).
    // "no backlog was cleared" is not "no backlogs" and is ignored.
    const mentions: { index: number; value: number }[] = [];
    const collect = (re: RegExp, value: (m: RegExpMatchArray) => number) => {
      for (const m of t.matchAll(re)) mentions.push({ index: m.index ?? 0, value: value(m) });
    };
    collect(/\b(no|zero|nil)\s+(active\s+)?backlogs?\b(?!\s+(?:was|were|has been|have been)?\s*(?:cleared|removed)\b)/g, () => 0);
    collect(/backlogs?\s*[:=]\s*(none|nil|zero|\d+)\b/g, (m) =>
      /^\d+$/.test(m[1]) ? parseInt(m[1], 10) : 0);
    collect(/(\d+)\s+active\s+backlogs?\b/g, (m) => parseInt(m[1], 10));
    collect(/\b(active backlog|backlog in|has a backlog|one backlog)\b/g, () => 1);
    if (mentions.length === 0) return null;
    mentions.sort((a, b) => a.index - b.index);
    return mentions[mentions.length - 1].value;
  }
  if (key === "pct10" || key === "pct12") {
    const cls = key === "pct10" ? "10" : "12";
    const v =
      num(t.match(new RegExp(`(?:class|grade)\\s*${cls}[^0-9]{0,40}?(\\d+(?:\\.\\d+)?)\\s*%`))?.[1]) ??
      num(t.match(new RegExp(`(\\d+(?:\\.\\d+)?)\\s*%[^.]{0,30}?(?:class|grade)\\s*${cls}`))?.[1]);
    return v !== null && v >= 0 && v <= 100 ? v : null;
  }
  if (key === "gradYear") {
    const v = num(
      t.match(/(?:graduat\w*|batch of|class of|passing out)[^0-9]{0,20}?(20\d{2})/)?.[1] ??
        t.match(/(20\d{2})\s*(?:batch|graduat\w*)/)?.[1],
    );
    return v;
  }
  if (key === "pct") {
    const v =
      num(t.match(/(?:aggregate|overall|percentage|marks)[^0-9]{0,30}?(?:is|of|:|=)?\s*(\d+(?:\.\d+)?)\s*%/)?.[1]) ??
      num(t.match(/(\d+(?:\.\d+)?)\s*%\s*(?:aggregate|overall|marks)/)?.[1]);
    return v !== null && v >= 0 && v <= 100 ? v : null;
  }
  // attendance — only class/general attendance counts. A workshop /
  // seminar / training attendance figure must not satisfy a class
  // attendance rule, so mentions in those contexts are skipped; if
  // that is the only figure, the fact is missing, not satisfied.
  const nonClass = /\b(workshop|seminar|training|webinar|conference|event|internship|club|sports)\b/;
  for (const m of t.matchAll(/([a-z ]{0,30}?)\battendance\b([^0-9%]{0,30}?)(\d+(?:\.\d+)?)\s*%/g)) {
    if (nonClass.test(m[1]) || nonClass.test(m[2])) continue;
    const v = num(m[3]);
    if (v !== null && v >= 0 && v <= 100) return v;
  }
  for (const m of t.matchAll(/(\d+(?:\.\d+)?)\s*%\s*([a-z ]{0,20}?)\battendance\b/g)) {
    if (nonClass.test(m[2])) continue;
    const v = num(m[1]);
    if (v !== null && v >= 0 && v <= 100) return v;
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Deterministic decision                                              */
/* ------------------------------------------------------------------ */

type FactState =
  | { state: "satisfied"; docId: string; value: number }
  | { state: "violated"; docId: string; value: number }
  | { state: "missing" }
  | { state: "conflict"; docIds: string[] };

function resolveFact(docs: Classified[], req: Requirement): FactState {
  const candidates: { doc: Classified; value: number }[] = [];
  for (const doc of docs) {
    if (doc.kind === "final_policy" || doc.kind === "draft_policy") continue;
    const value = extractFact(doc.text, req.key);
    if (value !== null) candidates.push({ doc, value });
  }
  if (candidates.length === 0) return { state: "missing" };

  const topAuthority = Math.max(...candidates.map((c) => c.doc.authority));
  const top = candidates.filter((c) => c.doc.authority === topAuthority);
  const distinct = [...new Set(top.map((c) => c.value))];
  if (distinct.length > 1)
    return { state: "conflict", docIds: top.map((c) => c.doc.id).slice(0, 3) };

  const { doc, value } = top[0];
  const ok = req.key === "backlogs" ? value <= req.threshold
    : req.key === "gradYear" ? value === req.threshold
    : req.strict ? value > req.threshold
    : value >= req.threshold;
  return ok
    ? { state: "satisfied", docId: doc.id, value }
    : { state: "violated", docId: doc.id, value };
}

const BRANCHES: [string, RegExp][] = [
  ["CSE", /\b(cse|computer science)\b/i],
  ["IT", /(information technology|Information Technology|\bIT\b)/],
  ["ECE", /\b(ece|electronics( and communication)?)\b/i],
  ["EEE", /\b(eee|electrical( and electronics)?)\b/i],
  ["ME", /\b(mechanical)\b/i],
  ["CE", /\b(civil)\b/i],
  ["AI", /\b(artificial intelligence|ai\/ml|data science)\b/i],
];
function branchesIn(text: string): string[] {
  return BRANCHES.filter(([, re]) => re.test(text)).map(([k]) => k);
}
/** Allowed branches, only when the policy restricts them ("only X ..."). */
function allowedBranches(policyText: string): string[] {
  // Sentence-scoped: "Only CSE/IT students are eligible" and
  // "CSE and IT students only" both restrict; an unrelated "only"
  // elsewhere in the policy does not.
  const sentences = policyText.split(/(?<=[.!?])\s+(?=[A-Z])/);
  const found = new Set<string>();
  for (const s of sentences) {
    if (!/\bonly\b/i.test(s) || !/\b(branch|branches|students?|eligible)\b/i.test(s)) continue;
    const inSentence = branchesIn(s);
    // "Only these branches are eligible" — branches named elsewhere.
    (inSentence.length ? inSentence : branchesIn(policyText)).forEach((b) => found.add(b));
  }
  return [...found];
}

const BRANCH_NAME_SRC: [string, string][] = [
  ["CSE", "cse|computer science"],
  ["IT", "information technology|IT"],
  ["ECE", "ece|electronics(?: and communication)?"],
  ["EEE", "eee|electrical(?: and electronics)?"],
  ["ME", "mechanical(?: engineering)?"],
  ["CE", "civil(?: engineering)?"],
  ["AI", "artificial intelligence|ai\\/ml|data science"],
];
/**
 * The student's own branch from a record. Explicit "X branch" /
 * "in the X branch" / "X student" phrasing wins; a department that
 * merely speaks ("the IT department confirms Asha is in the
 * Mechanical branch") is not the student's branch.
 */
function studentBranches(text: string): string[] {
  const tiers: ((src: string) => RegExp)[] = [
    (s) => new RegExp(`\\b(?:${s})\\s+branch\\b`, "i"),
    (s) => new RegExp(`\\bbranch\\s*(?:is|:|=)\\s*(?:${s})\\b`, "i"),
    (s) => new RegExp(`\\b(?:${s})\\s+student\\b`, "i"),
    (s) => new RegExp(`\\b(?:student|enrolled|belongs|pursuing)\\b[^.]{0,20}?\\b(?:${s})\\b`, "i"),
    // "in/from/of the X department", unless that department is the
    // speaker ("the IT department confirms/says/reports …").
    (s) => new RegExp(`\\b(?:in|from|of)\\s+the\\s+(?:${s})\\s+department\\b(?!\\s+(?:confirms?|says|states?|reports?|announces?|informs?|notifies)\\b)`, "i"),
    (s) => new RegExp(`\\b(?:${s})\\s+department\\b(?!\\s+(?:confirms?|says|states?|reports?|announces?|informs?|notifies)\\b)`, "i"),
  ];
  for (const make of tiers) {
    const found = BRANCH_NAME_SRC.filter(([, src]) => make(src).test(text)).map(([k]) => k);
    if (found.length > 0) return found;
  }
  // Fallback: any branch mention, with speaking-department mentions
  // ("the IT department confirms …") stripped first.
  const cleaned = text.replace(
    /\b(?:cse|IT|ece|eee|mechanical|civil|computer science|information technology|electronics|electrical)\s+department\s+(?:confirms?|says|states?|reports?|announces?|informs?|notifies)\b/gi,
    "",
  );
  return branchesIn(cleaned);
}

/**
 * Branch-specific CGPA exception in a policy, e.g. "CGPA ≥ 7.0 …
 * except CSE students who need 6.5" → { branch: "CSE", threshold: 6.5 }.
 */
function cgpaBranchException(policyText: string): { branch: string; threshold: number } | null {
  const m = policyText.match(/\b(?:except|exception for|exception:)\b/i);
  if (!m || m.index === undefined) return null;
  // Clause runs to the end of its sentence; a decimal point in the
  // threshold ("need 6.5") must not truncate it.
  const clause = policyText.slice(m.index + m[0].length).split(/;\s|\.\s+(?=[A-Z])/)[0];
  const branch = branchesIn(clause)[0];
  if (!branch) return null;
  const numbers = [...clause.matchAll(/(\d+(?:\.\d+)?)/g)]
    .map((x) => parseFloat(x[1]))
    .filter((n) => n > 0 && n <= 10);
  if (numbers.length === 0) return null;
  return { branch, threshold: numbers[numbers.length - 1] };
}

/* ------------------------------------------------------------------ */
/* Candidate / company scoping, dates, OR groups                       */
/* ------------------------------------------------------------------ */

const NAME_STOP = new Set(["does", "is", "the", "a", "an", "will", "can", "should", "what", "who"]);
/** Candidate first name from the question ("Does Asha qualify…?"), if any.
 *  A two-word name ("Does Asha Rahman qualify?") yields the first
 *  name, which is how records refer to the candidate. */
function candidateName(question: string): string | null {
  const m =
    question.match(/\bdoes\s+([A-Z][a-z]+)(?:\s+[A-Z][a-z]+)?\s+(?:qualify|meet|satisfy|pass)\b/i) ??
    question.match(/\bis\s+([A-Z][a-z]+)(?:\s+[A-Z][a-z]+)?\s+eligible\b/i) ??
    question.match(/\b([A-Z][a-z]+)(?:\s+[A-Z][a-z]+)?'s\s+eligibility\b/i);
  if (!m || NAME_STOP.has(m[1].toLowerCase())) return null;
  return m[1];
}

/** Explicit subject name of a record ("Official transcript: Rahim has…"). */
function subjectName(text: string): string | null {
  const m =
    text.match(/:\s*([A-Z][a-z]+)(?:'s)?\s+(?:has|is|scored|applied|graduated|was)\b/) ??
    text.match(/^([A-Z][a-z]+)\s+(?:has|is|scored)\b/) ??
    text.match(/\b([A-Z][a-z]+)'s\s+(?:cgpa|gpa|attendance|backlog)/i);
  return m ? m[1] : null;
}

/** True when a record is explicitly about someone other than the candidate. */
function aboutOtherCandidate(doc: Classified, candidate: string | null): boolean {
  if (!candidate || doc.kind === "final_policy" || doc.kind === "draft_policy") return false;
  const subject = subjectName(doc.text);
  if (!subject || subject.toLowerCase() === candidate.toLowerCase()) return false;
  return !new RegExp(`\\b${candidate}\\b`, "i").test(doc.text);
}

/** Company named by a policy ("Final policy: Nexa requires…"), if any. */
function companyOf(policyText: string): string | null {
  const m =
    policyText.match(/(?:policy[:\s]+)([A-Z][A-Za-z0-9&.-]*)\s+(?:requires|drive|eligibility)/) ??
    policyText.match(/\b([A-Z][A-Za-z0-9&.-]*)\s+(?:requires|drive)\b/);
  return m ? m[1] : null;
}

const MONTHS: Record<string, number> = {
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6,
  july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};
interface SimpleDate { y: number | null; m: number; d: number }
function parseDate(text: string): SimpleDate | null {
  const t = text.toLowerCase();
  let m = t.match(/\b(\d{1,2})(?:st|nd|rd|th)?\s+(january|february|march|april|may|june|july|august|september|october|november|december)(?:\s*,?\s*(\d{4}))?/);
  if (m) return { d: +m[1], m: MONTHS[m[2]], y: m[3] ? +m[3] : null };
  m = t.match(/\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*,?\s*(\d{4}))?/);
  if (m) return { m: MONTHS[m[1]], d: +m[2], y: m[3] ? +m[3] : null };
  return null;
}
function dateAfter(a: SimpleDate, b: SimpleDate): boolean {
  if (a.y !== null && b.y !== null && a.y !== b.y) return a.y > b.y;
  return a.m !== b.m ? a.m > b.m : a.d > b.d;
}

/** Requirement keys joined by "or" in a policy clause ("CGPA … or attendance …"). */
function orKeysIn(policyText: string): Set<FactKey> {
  const keys = new Set<FactKey>();
  const keyOf = (segment: string): FactKey[] => {
    const t = segment.toLowerCase();
    const found: FactKey[] = [];
    if (/\b(cgpa|gpa)\b/.test(t)) found.push("cgpa");
    if (/backlogs?\b/.test(t)) found.push("backlogs");
    if (/attendance/.test(t)) found.push("attendance");
    if (/(?:class|grade)\s*10\b/.test(t)) found.push("pct10");
    if (/(?:class|grade)\s*12\b/.test(t)) found.push("pct12");
    if (/\b(aggregate|overall|percentage)\b/.test(t)) found.push("pct");
    return found;
  };
  for (const m of policyText.matchAll(/\bor\b/gi)) {
    const idx = m.index ?? 0;
    // "7.0 or above" is an inclusive threshold, not an alternative.
    if (/^\s+(above|below|more|less|higher|lower|better)\b/i.test(policyText.slice(idx + 2)))
      continue;
    const before = policyText.slice(0, idx);
    const leftStart = Math.max(before.lastIndexOf(","), before.lastIndexOf(";"),
      before.lastIndexOf(". "), before.lastIndexOf(":"));
    const after = policyText.slice(idx + 2);
    const rightEnd = after.search(/[,;]|\.\s/);
    const left = keyOf(before.slice(leftStart + 1));
    const right = keyOf(rightEnd === -1 ? after : after.slice(0, rightEnd));
    if (left.length && right.length) [...left, ...right].forEach((k) => keys.add(k));
  }
  return keys.size >= 2 ? keys : new Set();
}

export function deterministicVerdict(docs: Doc[], question = ""): Verdict | null {
  const candidate = candidateName(question);
  const classified = docs.map(classify)
    .filter((d) => !aboutOtherCandidate(d, candidate));
  let finals = classified.filter((d) => d.kind === "final_policy");
  const superseding = finals.filter((d) =>
    /\b(supersede[sd]?|replaces all|revised final|final revised|replaces the (?:earlier|previous|prior|old)|updated final policy|replacement final policy)\b/i.test(d.text));
  if (superseding.length === 1 && finals.length > 1) finals = superseding;
  // Several companies' policies in one packet: keep only the company the
  // question asks about, when every other policy names a different one.
  if (finals.length > 1 && question) {
    const asked = finals.filter((f) => {
      const c = companyOf(f.text);
      return c !== null && new RegExp(`\\b${c}\\b`, "i").test(question);
    });
    const othersNamed = finals.filter((f) => !asked.includes(f))
      .every((f) => companyOf(f.text) !== null);
    if (asked.length >= 1 && asked.length < finals.length && othersNamed) finals = asked;
  }
  const drafts = classified.filter((d) => d.kind === "draft_policy");

  // No governing policy: a draft alone never decides a case.
  if (finals.length === 0) {
    if (drafts.length > 0)
      return {
        decision: "insufficient_info",
        evidence: [drafts[0].id],
        explanation:
          "Only a draft policy is in the packet; a final policy is needed to decide.",
        source: "deterministic",
      };
    return null; // let the LLM try to read the packet
  }

  // Merge requirements across final policies; conflicting thresholds = conflict.
  const byKey = new Map<FactKey, { req: Requirement; policyId: string }>();
  for (const policy of finals) {
    for (const req of extractRequirements(policy.text)) {
      const existing = byKey.get(req.key);
      if (existing && existing.req.threshold !== req.threshold) {
        return {
          decision: "insufficient_info",
          evidence: unique([existing.policyId, policy.id]),
          explanation: `Two final policies set different ${req.key} thresholds (${existing.req.threshold} vs ${req.threshold}).`,
          source: "deterministic",
        };
      }
      if (!existing) byKey.set(req.key, { req, policyId: policy.id });
    }
  }
  if (byKey.size === 0) return null;

  // The student's branch, from the highest-authority record stating
  // one. Needed both for branch restrictions and for branch-specific
  // CGPA exceptions ("except CSE students who need 6.5").
  const withBranch = classified
    .filter((d) => d.kind !== "final_policy" && d.kind !== "draft_policy" && d.kind !== "message")
    .map((d) => ({ d, b: studentBranches(d.text) }))
    .filter((x) => x.b.length > 0)
    .sort((a, b) => b.d.authority - a.d.authority);
  const branchDoc = withBranch[0] ?? null;

  let branchEvidence: string[] = [];
  const exception = finals
    .map((f) => ({ f, ex: cgpaBranchException(f.text) }))
    .find((x) => x.ex !== null);
  const cgpaEntry = byKey.get("cgpa");
  if (exception?.ex && cgpaEntry && branchDoc?.b.includes(exception.ex.branch)) {
    cgpaEntry.req = {
      ...cgpaEntry.req,
      threshold: exception.ex.threshold,
      strict: false,
      label: `CGPA at least ${exception.ex.threshold} (${exception.ex.branch} exception)`,
    };
    branchEvidence = [exception.f.id, branchDoc.d.id];
  }

  const results = [...byKey.values()].map(({ req, policyId }) => ({
    req,
    policyId,
    fact: resolveFact(classified, req),
  }));

  // Exception exists but the branch is unknown and the CGPA sits
  // between the exception and main thresholds: undecidable, not a
  // proven disqualifier.
  if (exception?.ex && cgpaEntry && !branchDoc) {
    const r = results.find((x) => x.req.key === "cgpa");
    if (r && r.fact.state === "violated" && r.fact.value >= exception.ex.threshold)
      r.fact = { state: "missing" };
  }

  // 0) Branch restriction, when the governing policy states one.
  const allowed = [...new Set(finals.flatMap((f) => allowedBranches(f.text)))];
  if (allowed.length > 0) {
    const policyId = finals.find((f) => allowedBranches(f.text).length > 0)!.id;
    if (withBranch.length === 0) {
      return {
        decision: "insufficient_info",
        evidence: unique([policyId, ...results.filter((r) => r.fact.state === "satisfied").map((r) => (r.fact as { docId: string }).docId)]).slice(0, 5),
        explanation: `No authoritative record proves the student's branch (allowed: ${allowed.join(", ")}).`,
        source: "deterministic",
      };
    }
    const top = withBranch[0];
    if (!top.b.some((b) => allowed.includes(b))) {
      return {
        decision: "ineligible",
        evidence: unique([policyId, top.d.id]),
        explanation: `Disqualifier proven: only ${allowed.join(", ")} branches are eligible, record shows ${top.b.join(", ")}.`,
        source: "deterministic",
      };
    }
    branchEvidence = unique([...branchEvidence, policyId, top.d.id]);
  }

  // 0b) Deadline: applied late, or a backlog cleared only after the
  // deadline the policy assesses eligibility at, is a disqualifier.
  for (const policy of finals) {
    const sentence = policy.text.split(/(?<=[.!?])\s+(?=[A-Z])/)
      .find((s) => /\b(deadline|apply by|submitted by|as of)\b/i.test(s));
    const deadline = sentence ? parseDate(sentence) : null;
    if (!deadline) continue;
    for (const doc of classified) {
      if (doc.kind === "final_policy" || doc.kind === "draft_policy" || doc.kind === "message") continue;
      const applied = doc.text.match(/\bapplied on\b[^.]*/i)?.[0] ??
        doc.text.match(/\bapplication (?:submitted|filed) on\b[^.]*/i)?.[0];
      const cleared = /backlog/i.test(doc.text)
        ? doc.text.match(/\bcleared on\b[^.]*/i)?.[0] : undefined;
      const when = applied ? parseDate(applied) : cleared ? parseDate(cleared) : null;
      if (when && dateAfter(when, deadline)) {
        return {
          decision: "ineligible",
          evidence: unique([policy.id, doc.id]),
          explanation: applied
            ? "Disqualifier proven: application submitted after the policy deadline."
            : "Disqualifier proven: backlog was cleared only after the policy deadline.",
          source: "deterministic",
        };
      }
    }
  }

  // Requirements joined by "or" need only one satisfied member.
  const orKeys = new Set<FactKey>();
  finals.forEach((f) => orKeysIn(f.text).forEach((k) => orKeys.add(k)));
  const orResults = results.filter((r) => orKeys.has(r.req.key));
  const orSatisfied = orResults.some((r) => r.fact.state === "satisfied");
  const effective = orSatisfied
    ? results.filter((r) => !orKeys.has(r.req.key) || r === orResults.find((x) => x.fact.state === "satisfied"))
    : results;

  // 1) A proven disqualifier is enough to rule the student out.
  const violated = effective.find((r) => r.fact.state === "violated" && !orKeys.has(r.req.key));
  if (violated && violated.fact.state === "violated") {
    return {
      decision: "ineligible",
      evidence: unique([violated.policyId, violated.fact.docId]),
      explanation: `Disqualifier proven: ${violated.req.label} required, record shows ${violated.fact.value}.`,
      source: "deterministic",
    };
  }
  if (!orSatisfied && orResults.length >= 2 &&
      orResults.every((r) => r.fact.state === "violated")) {
    return {
      decision: "ineligible",
      evidence: unique([orResults[0].policyId,
        ...orResults.map((r) => (r.fact as { docId: string }).docId)]).slice(0, 5),
      explanation: `Disqualifier proven: none of the alternatives met (${orResults.map((r) => r.req.label).join(" or ")}).`,
      source: "deterministic",
    };
  }

  // 2) Conflicting records of equal authority → insufficient_info.
  const conflict = effective.find((r) => r.fact.state === "conflict");
  if (conflict && conflict.fact.state === "conflict") {
    return {
      decision: "insufficient_info",
      evidence: unique([conflict.policyId, ...conflict.fact.docIds]).slice(0, 5),
      explanation: `Records of equal authority disagree on ${conflict.req.key}; cannot decide.`,
      source: "deterministic",
    };
  }

  // 3) Missing evidence → insufficient_info.
  const missing = effective.filter((r) => r.fact.state === "missing");
  if (missing.length > 0) {
    const satisfiedIds = effective
      .filter((r) => r.fact.state === "satisfied")
      .map((r) => (r.fact as { docId: string }).docId);
    return {
      decision: "insufficient_info",
      evidence: unique([effective[0].policyId, ...satisfiedIds]).slice(0, 5),
      explanation: `No authoritative record proves: ${missing.map((m) => m.req.label).join("; ")}.`,
      source: "deterministic",
    };
  }

  // 4) Every requirement proven → eligible, one citation per requirement.
  const evidence = unique([
    ...branchEvidence,
    ...effective.map((r) => r.policyId),
    ...effective.map((r) => (r.fact as { docId: string }).docId),
  ]).slice(0, 5);
  return {
    decision: "eligible",
    evidence,
    explanation: `All requirements proven: ${effective.map((r) => r.req.label).join("; ")}.`,
    source: "deterministic",
  };
}

function unique(ids: string[]): string[] {
  return [...new Set(ids)];
}

/* ------------------------------------------------------------------ */
/* Validator + evidence minimizer                                      */
/* ------------------------------------------------------------------ */

const DECISIONS: Decision[] = ["eligible", "ineligible", "insufficient_info"];

/** Returns a spec-valid verdict, or null if it cannot be repaired. */
export function validate(raw: unknown, docs: Doc[]): Verdict | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!DECISIONS.includes(r.decision as Decision)) return null;
  if (!Array.isArray(r.evidence)) return null;
  const packetIds = new Set(docs.map((d) => d.id));
  const evidence = unique(
    r.evidence.filter((e): e is string => typeof e === "string" && packetIds.has(e)),
  ).slice(0, 5);
  if (evidence.length === 0) return null;
  return {
    decision: r.decision as Decision,
    evidence,
    explanation:
      typeof r.explanation === "string" && r.explanation.trim()
        ? r.explanation.trim().slice(0, 300)
        : "Decided from the cited records.",
    source: "llm",
  };
}

/**
 * Greedily drop citations whose removal still lets the deterministic
 * engine prove the same decision from the remaining cited records.
 * Evidence points reward the smallest correct set, so every
 * unnecessary citation costs score.
 */
export function minimize(verdict: Verdict, docs: Doc[], question = ""): Verdict {
  let evidence = [...verdict.evidence];
  for (const id of [...evidence]) {
    if (evidence.length <= 1) break;
    const rest = evidence.filter((e) => e !== id);
    const subset = docs.filter((d) => rest.includes(d.id));
    const recheck = deterministicVerdict(subset, question);
    if (recheck && recheck.decision === verdict.decision) evidence = rest;
  }
  return { ...verdict, evidence };
}

/* ------------------------------------------------------------------ */
/* LLM rescue path (optional, env-configured)                          */
/* ------------------------------------------------------------------ */

async function llmVerdict(question: string, docs: Doc[]): Promise<Verdict | null> {
  const key = process.env.LLM_API_KEY;
  if (!key) return null;
  let base = (process.env.LLM_BASE_URL || "https://api.openai.com/v1")
    .trim()
    .replace(/\/+$/, "")
    .replace(/\/chat\/completions$/, "");
  // Gemini's OpenAI-compatible layer lives under /v1beta/openai; a base
  // URL missing that segment 404s every model, so repair it here rather
  // than depending on the env value being typed perfectly.
  if (base.includes("generativelanguage.googleapis.com") && !base.endsWith("/openai")) {
    base = base.replace(/\/v1beta$/, "") + "/v1beta/openai";
  }
  const primaryModel = (process.env.LLM_MODEL || "gpt-4o-mini").trim();

  const packet = docs.map((d) => `[${d.id}] ${d.text}`).join("\n");
  const prompt = `You are the placement-office agent in "Context War".
Question: ${question || "Does the student qualify for the drive?"}

Records:
${packet}

Rules:
- A final policy replaces its draft. An official correction replaces the earlier record.
- Official records outrank messages and claims.
- A proven disqualifier alone makes the student "ineligible".
- Otherwise, missing evidence or conflicting records of equal authority mean "insufficient_info".
- Cite the SMALLEST set of records that proves the answer: 1 to 5 distinct IDs, only IDs shown above.
- Search for a disqualifier first; do not cite unrelated records.

Reply with ONLY strict JSON, no markdown:
{"decision":"eligible"|"ineligible"|"insufficient_info","evidence":["D1"],"explanation":"one short sentence"}`;

  // Some OpenAI-compatible providers (e.g. Gemini) reject
  // response_format, wrap JSON in code fences, or don't serve the
  // configured model name. Try progressively simpler variants so a
  // rescue call fails only when the provider is truly unreachable.
  const models = [primaryModel];
  if (base.includes("googleapis")) {
    // Current Flash IDs (verified against the key's model list,
    // 2026-12-19); the 1.5/2.0 IDs 404 as retired.
    for (const m of ["gemini-3.8-flash", "gemini-flash-latest", "gemini-3.5-flash"])
      if (!models.includes(m)) models.push(m);
  }

  const parseContent = (content: string): Verdict | null => {
    const cleaned = content
      .replace(/```(?:json)?/gi, "")
      .trim();
    const candidates = [cleaned];
    const block = cleaned.match(/\{[\s\S]*\}/);
    if (block && block[0] !== cleaned) candidates.push(block[0]);
    for (const c of candidates) {
      try {
        const v = validate(JSON.parse(c), docs);
        if (v) return v;
      } catch {
        /* try next candidate */
      }
    }
    return null;
  };

  // Hard budget: the whole rescue must finish within 1 second, so a
  // slow or overloaded provider can never delay the answer.
  const deadline = Date.now() + 1_000;

  const attempt = async (
    model: string,
    useJsonFormat: boolean,
  ): Promise<{ verdict: Verdict | null; status: number }> => {
    const remaining = deadline - Date.now();
    if (remaining <= 50) return { verdict: null, status: 0 };
    try {
      const res = await fetch(`${base}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          temperature: 0,
          ...(useJsonFormat ? { response_format: { type: "json_object" } } : {}),
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(remaining),
      });
      if (!res.ok) {
        console.error(`llmVerdict: provider returned ${res.status} for model ${model}`);
        return { verdict: null, status: res.status };
      }
      const data = (await res.json()) as {
        choices?: { message?: { content?: string } }[];
      };
      const content = data.choices?.[0]?.message?.content;
      if (!content) return { verdict: null, status: res.status };
      return { verdict: parseContent(content), status: res.status };
    } catch {
      return { verdict: null, status: 0 };
    }
  };

  for (const model of models) {
    if (Date.now() >= deadline) break;
    const first = await attempt(model, true);
    if (first.verdict) return first.verdict;
    // Retry without response_format unless the model itself is missing
    // (404) — then move straight to the next fallback model.
    if (first.status !== 404) {
      const second = await attempt(model, false);
      if (second.verdict) return second.verdict;
      if (second.status !== 404 && model === primaryModel && models.length === 1)
        return null;
    }
  }
  return null;
}

/* ------------------------------------------------------------------ */
/* Orchestration                                                       */
/* ------------------------------------------------------------------ */

export async function decide(question: string, docs: Doc[]): Promise<Verdict> {
  const deterministic = deterministicVerdict(docs, question);

  // Confident deterministic answers (eligible / ineligible / true
  // conflict) stand on their own — they already cite a minimal set.
  if (deterministic && deterministic.decision !== "insufficient_info")
    return deterministic;
  if (deterministic && /disagree|different .* thresholds|draft policy/i.test(deterministic.explanation))
    return deterministic;

  // Otherwise the packet may use wording the parser missed: ask the LLM.
  const llm = await llmVerdict(question, docs);
  if (llm) return minimize(llm, docs, question);

  if (deterministic) return deterministic;

  // Last resort: always return spec-valid JSON rather than an error.
  return {
    decision: "insufficient_info",
    evidence: docs.slice(0, 1).map((d) => d.id),
    explanation: "The packet could not be resolved into a proven decision.",
    source: "fallback",
  };
}
