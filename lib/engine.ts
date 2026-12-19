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

type FactKey = "cgpa" | "backlogs" | "attendance";

interface Requirement {
  key: FactKey;
  /** cgpa/attendance: minimum allowed. backlogs: maximum allowed. */
  threshold: number;
  label: string;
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
  if (cgpa !== null && cgpa > 0 && cgpa <= 10)
    reqs.push({ key: "cgpa", threshold: cgpa, label: `CGPA at least ${cgpa}` });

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

  return reqs;
}

/** Extract a student's fact value from a non-policy document. */
function extractFact(text: string, key: FactKey): number | null {
  const t = text.toLowerCase();
  if (key === "cgpa") {
    const v =
      num(t.match(/(?:cgpa|gpa)\s*(?:is|of|:|=|stands at)?\s*(\d+(?:\.\d+)?)/)?.[1]) ??
      num(t.match(/(\d+(?:\.\d+)?)\s*(?:cgpa|gpa)\b/)?.[1]);
    return v !== null && v > 0 && v <= 10 ? v : null;
  }
  if (key === "backlogs") {
    if (/\b(no|zero|nil)\s+(active\s+)?backlogs?\b/.test(t)) return 0;
    if (/backlogs?\s*[:=]\s*(none|nil|zero|0)\b/.test(t)) return 0;
    const n = num(t.match(/(\d+)\s+active\s+backlogs?/)?.[1]);
    if (n !== null) return n;
    if (/\b(active backlog|backlog in|has a backlog|one backlog)\b/.test(t)) return 1;
    return null;
  }
  // attendance
  const v =
    num(t.match(/attendance\s*(?:is|of|:|=)?\s*(\d+(?:\.\d+)?)\s*%/)?.[1]) ??
    num(t.match(/(\d+(?:\.\d+)?)\s*%\s*attendance/)?.[1]);
  return v !== null && v >= 0 && v <= 100 ? v : null;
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
  const ok = req.key === "backlogs" ? value <= req.threshold : value >= req.threshold;
  return ok
    ? { state: "satisfied", docId: doc.id, value }
    : { state: "violated", docId: doc.id, value };
}

export function deterministicVerdict(docs: Doc[]): Verdict | null {
  const classified = docs.map(classify);
  const finals = classified.filter((d) => d.kind === "final_policy");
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

  const results = [...byKey.values()].map(({ req, policyId }) => ({
    req,
    policyId,
    fact: resolveFact(classified, req),
  }));

  // 1) A proven disqualifier is enough to rule the student out.
  const violated = results.find((r) => r.fact.state === "violated");
  if (violated && violated.fact.state === "violated") {
    return {
      decision: "ineligible",
      evidence: unique([violated.policyId, violated.fact.docId]),
      explanation: `Disqualifier proven: ${violated.req.label} required, record shows ${violated.fact.value}.`,
      source: "deterministic",
    };
  }

  // 2) Conflicting records of equal authority → insufficient_info.
  const conflict = results.find((r) => r.fact.state === "conflict");
  if (conflict && conflict.fact.state === "conflict") {
    return {
      decision: "insufficient_info",
      evidence: unique([conflict.policyId, ...conflict.fact.docIds]).slice(0, 5),
      explanation: `Records of equal authority disagree on ${conflict.req.key}; cannot decide.`,
      source: "deterministic",
    };
  }

  // 3) Missing evidence → insufficient_info.
  const missing = results.filter((r) => r.fact.state === "missing");
  if (missing.length > 0) {
    const satisfiedIds = results
      .filter((r) => r.fact.state === "satisfied")
      .map((r) => (r.fact as { docId: string }).docId);
    return {
      decision: "insufficient_info",
      evidence: unique([results[0].policyId, ...satisfiedIds]).slice(0, 5),
      explanation: `No authoritative record proves: ${missing.map((m) => m.req.label).join("; ")}.`,
      source: "deterministic",
    };
  }

  // 4) Every requirement proven → eligible, one citation per requirement.
  const evidence = unique([
    ...results.map((r) => r.policyId),
    ...results.map((r) => (r.fact as { docId: string }).docId),
  ]).slice(0, 5);
  return {
    decision: "eligible",
    evidence,
    explanation: `All requirements proven: ${results.map((r) => r.req.label).join("; ")}.`,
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
export function minimize(verdict: Verdict, docs: Doc[]): Verdict {
  let evidence = [...verdict.evidence];
  for (const id of [...evidence]) {
    if (evidence.length <= 1) break;
    const rest = evidence.filter((e) => e !== id);
    const subset = docs.filter((d) => rest.includes(d.id));
    const recheck = deterministicVerdict(subset);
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
  const base = (process.env.LLM_BASE_URL || "https://api.openai.com/v1").replace(/\/$/, "");
  const model = process.env.LLM_MODEL || "gpt-4o-mini";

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

  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model,
        temperature: 0,
        response_format: { type: "json_object" },
        messages: [{ role: "user", content: prompt }],
      }),
      signal: AbortSignal.timeout(25_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = data.choices?.[0]?.message?.content;
    if (!content) return null;
    return validate(JSON.parse(content), docs);
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Orchestration                                                       */
/* ------------------------------------------------------------------ */

export async function decide(question: string, docs: Doc[]): Promise<Verdict> {
  const deterministic = deterministicVerdict(docs);

  // Confident deterministic answers (eligible / ineligible / true
  // conflict) stand on their own — they already cite a minimal set.
  if (deterministic && deterministic.decision !== "insufficient_info")
    return deterministic;
  if (deterministic && /disagree|different .* thresholds|draft policy/i.test(deterministic.explanation))
    return deterministic;

  // Otherwise the packet may use wording the parser missed: ask the LLM.
  const llm = await llmVerdict(question, docs);
  if (llm) return minimize(llm, docs);

  if (deterministic) return deterministic;

  // Last resort: always return spec-valid JSON rather than an error.
  return {
    decision: "insufficient_info",
    evidence: docs.slice(0, 1).map((d) => d.id),
    explanation: "The packet could not be resolved into a proven decision.",
    source: "fallback",
  };
}
