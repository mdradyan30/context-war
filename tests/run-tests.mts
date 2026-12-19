/**
 * The 8 self-test cases from the build plan, run against the
 * deterministic path (no LLM key needed):  npm test
 */
import { decide, type Doc } from "../lib/engine";

interface Case {
  name: string;
  question: string;
  docs: Doc[];
  expectDecision: string;
  expectEvidence?: string[]; // exact set, order-insensitive
  maxEvidence?: number;
}

const policy: Doc = {
  id: "D1",
  text: "Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs.",
};

const cases: Case[] = [
  {
    name: "1. Demo case: final 7.0 + CGPA 7.2 + no backlog + draft 7.5 → eligible, exactly 3 IDs",
    question: "Does Asha qualify for the Nexa drive?",
    docs: [
      policy,
      { id: "D2", text: "Draft policy: Nexa requires a CGPA of at least 7.5." },
      { id: "D3", text: "Official transcript: Asha has a CGPA of 7.2." },
      { id: "D4", text: "Message from a classmate: Asha is brilliant, she will get placed." },
      { id: "D5", text: "Official record: Asha has no active backlogs." },
    ],
    expectDecision: "eligible",
    expectEvidence: ["D1", "D3", "D5"],
  },
  {
    name: "2. Correction case: old record shows backlog, official correction clears it → correction wins",
    question: "Does Rahim qualify?",
    docs: [
      policy,
      { id: "D2", text: "Official record: Rahim has a CGPA of 8.1." },
      { id: "D3", text: "Official record: Rahim has 1 active backlog." },
      {
        id: "D4",
        text: "Official correction: the backlog entry was a data-entry error; Rahim has no active backlogs.",
      },
    ],
    expectDecision: "eligible",
    expectEvidence: ["D1", "D2", "D4"],
  },
  {
    name: "3. Disqualifier case: everything fine except one proven active backlog → ineligible, few IDs",
    question: "Does Meera qualify?",
    docs: [
      policy,
      { id: "D2", text: "Official transcript: Meera has a CGPA of 9.4." },
      { id: "D3", text: "Official record: Meera has 2 active backlogs." },
    ],
    expectDecision: "ineligible",
    expectEvidence: ["D1", "D3"],
  },
  {
    name: "4. Missing evidence: no backlog record at all → insufficient_info",
    question: "Does Tanvir qualify?",
    docs: [
      policy,
      { id: "D2", text: "Official transcript: Tanvir has a CGPA of 7.9." },
      { id: "D3", text: "Library notice: books are due on Monday." },
    ],
    expectDecision: "insufficient_info",
    maxEvidence: 2,
  },
  {
    name: "5. Equal-authority conflict: two official records, two CGPAs → insufficient_info",
    question: "Does Sana qualify?",
    docs: [
      policy,
      { id: "D2", text: "Official transcript: Sana has a CGPA of 7.4." },
      { id: "D3", text: "Official record: Sana has a CGPA of 6.8." },
      { id: "D4", text: "Official record: Sana has no active backlogs." },
    ],
    expectDecision: "insufficient_info",
    expectEvidence: ["D1", "D2", "D3"],
  },
  {
    name: "6. Misleading message: friend claims eligible, record disagrees → record wins",
    question: "Does Arif qualify?",
    docs: [
      policy,
      { id: "D2", text: "Message from a friend: Arif is eligible, his CGPA is 9.0 and he has no backlogs." },
      { id: "D3", text: "Official transcript: Arif has a CGPA of 6.5." },
      { id: "D4", text: "Official record: Arif has no active backlogs." },
    ],
    expectDecision: "ineligible",
    expectEvidence: ["D1", "D3"],
  },
  {
    name: "7a. Single changed fact (7.0): exactly at the threshold → eligible",
    question: "Does Nila qualify?",
    docs: [
      policy,
      { id: "D2", text: "Official transcript: Nila has a CGPA of 7.0." },
      { id: "D3", text: "Official record: Nila has no active backlogs." },
    ],
    expectDecision: "eligible",
    expectEvidence: ["D1", "D2", "D3"],
  },
  {
    name: "7b. Single changed fact (6.9): just below the threshold → ineligible",
    question: "Does Nila qualify?",
    docs: [
      policy,
      { id: "D2", text: "Official transcript: Nila has a CGPA of 6.9." },
      { id: "D3", text: "Official record: Nila has no active backlogs." },
    ],
    expectDecision: "ineligible",
    expectEvidence: ["D1", "D2"],
  },
  {
    name: "8. Packet stuffed with irrelevant records → minimizer cites none of them",
    question: "Does Asha qualify for the Nexa drive?",
    docs: [
      policy,
      { id: "D2", text: "Draft policy: Nexa requires a CGPA of at least 7.5." },
      { id: "D3", text: "Official transcript: Asha has a CGPA of 7.2." },
      { id: "D5", text: "Official record: Asha has no active backlogs." },
      ...Array.from({ length: 24 }, (_, i) => ({
        id: `X${i + 1}`,
        text: `Notice ${i + 1}: campus event, canteen menu and bus schedule update.`,
      })),
    ],
    expectDecision: "eligible",
    expectEvidence: ["D1", "D3", "D5"],
  },
];

let failures = 0;
for (const c of cases) {
  const v = await decide(c.question, c.docs);
  const problems: string[] = [];
  if (v.decision !== c.expectDecision)
    problems.push(`decision ${v.decision} ≠ ${c.expectDecision}`);
  if (c.expectEvidence) {
    const got = [...v.evidence].sort().join(",");
    const want = [...c.expectEvidence].sort().join(",");
    if (got !== want) problems.push(`evidence [${got}] ≠ [${want}]`);
  }
  if (c.maxEvidence && v.evidence.length > c.maxEvidence)
    problems.push(`evidence count ${v.evidence.length} > ${c.maxEvidence}`);
  // Spec validity, always.
  const ids = new Set(c.docs.map((d) => d.id));
  if (v.evidence.length < 1 || v.evidence.length > 5) problems.push("evidence count out of 1–5");
  if (new Set(v.evidence).size !== v.evidence.length) problems.push("duplicate IDs");
  if (!v.evidence.every((id) => ids.has(id))) problems.push("unknown ID cited");

  if (problems.length) {
    failures++;
    console.log(`✗ ${c.name}\n    ${problems.join("; ")}  (got ${v.decision} [${v.evidence.join(", ")}])`);
  } else {
    console.log(`✓ ${c.name}  →  ${v.decision} [${v.evidence.join(", ")}]`);
  }
}

console.log(failures === 0 ? `\nAll ${cases.length} cases passed.` : `\n${failures} case(s) FAILED.`);
process.exit(failures === 0 ? 0 : 1);
