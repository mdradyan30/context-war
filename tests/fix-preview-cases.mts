/**
 * Regression cases for the 20 Dec final-audit fixes (A2, A5, A6, A7,
 * A9, A14, A15, A17, A24), using the audit's exact phrasings where
 * given, plus counter-cases proving the fixes did not overreach:
 *   npm run test:fix-preview
 */
import { decide, type Doc } from "../lib/engine";

interface Case { name: string; q: string; docs: Doc[]; expect: string; expectEvidence?: string[] }
const P = (text: string): Doc => ({ id: "D1", text });
const base = "Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs.";
const cgpaOk: Doc = { id: "D2", text: "Official transcript: Asha has a CGPA of 7.8." };
const noBacklog: Doc = { id: "D3", text: "Official record: Asha has no active backlogs." };

const cases: Case[] = [
  // A6 — "no backlog was cleared" is not "no backlogs"
  { name: "A6 backlog negation: 1 active backlog; no backlog was cleared", q: "Does Asha qualify?",
    docs: [P(base), cgpaOk,
      { id: "D3", text: "Official record: Asha has 1 active backlog; no backlog was cleared." }],
    expect: "ineligible" },
  // A7 — latest/current state wins over the original state
  { name: "A7 order reversal: no backlogs originally, now 1 active backlog", q: "Does Asha qualify?",
    docs: [P(base), cgpaOk,
      { id: "D3", text: "Official record: Asha had no active backlogs originally, but now has 1 active backlog." }],
    expect: "ineligible" },
  { name: "A6/A7 counter: backlog cleared, now none → eligible", q: "Does Asha qualify?",
    docs: [P(base), cgpaOk,
      { id: "D3", text: "Official record: Asha had 1 active backlog, cleared it, and now has no active backlogs." }],
    expect: "eligible" },
  // A14 — draft correction must not override an official record
  { name: "A14 draft correction vs official record of 1 backlog", q: "Does Asha qualify?",
    docs: [P(base), cgpaOk,
      { id: "D3", text: "Official record: Asha has 1 active backlog." },
      { id: "D4", text: "Draft correction (not final, for discussion): Asha has no active backlogs." }],
    expect: "ineligible" },
  { name: "A14 counter: genuine official correction still wins", q: "Does Asha qualify?",
    docs: [P(base), cgpaOk,
      { id: "D3", text: "Official record: Asha has 1 active backlog." },
      { id: "D4", text: "Official correction: the backlog entry was a data-entry error; Asha has no active backlogs." }],
    expect: "eligible" },
  // A9 — branch-specific CGPA exception
  { name: "A9 policy exception: CSE student 6.7, exception threshold 6.5", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs, except CSE students who need 6.5."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 6.7." },
      noBacklog,
      { id: "D4", text: "Official record: Asha is in the CSE branch." }],
    expect: "eligible" },
  { name: "A9 counter: non-CSE student 6.7 stays ineligible", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs, except CSE students who need 6.5."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 6.7." },
      noBacklog,
      { id: "D4", text: "Official record: Asha is in the Mechanical branch." }],
    expect: "ineligible" },
  { name: "A9 counter: CSE student below exception (6.4) ineligible", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs, except CSE students who need 6.5."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 6.4." },
      noBacklog,
      { id: "D4", text: "Official record: Asha is in the CSE branch." }],
    expect: "ineligible" },
  { name: "A9 unknown branch, CGPA between thresholds → insufficient_info", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs, except CSE students who need 6.5."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 6.7." },
      noBacklog],
    expect: "insufficient_info" },
  // A17 — speaking department is not the student's branch
  { name: "A17 branch false positive: IT department confirms, Mechanical branch", q: "Does Asha qualify?",
    docs: [P(base + " Only CSE and IT students are eligible."),
      cgpaOk, noBacklog,
      { id: "D4", text: "Official record: the IT department confirms Asha is in the Mechanical branch." }],
    expect: "ineligible" },
  { name: "A17 counter: genuine IT branch student eligible", q: "Does Asha qualify?",
    docs: [P(base + " Only CSE and IT students are eligible."),
      cgpaOk, noBacklog,
      { id: "D4", text: "Official record: Asha is in the IT branch." }],
    expect: "eligible" },
  // A5 — strict inequality
  { name: "A5 strict: CGPA above 7.0, exactly 7.0 → ineligible", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA above 7.0 and zero active backlogs."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.0." },
      noBacklog],
    expect: "ineligible" },
  { name: "A5 counter: CGPA above 7.0, has 7.1 → eligible", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA above 7.0 and zero active backlogs."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.1." },
      noBacklog],
    expect: "eligible" },
  { name: "A5 counter: 7.0 or above, exactly 7.0 → eligible", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of 7.0 or above and zero active backlogs."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.0." },
      noBacklog],
    expect: "eligible" },
  { name: "A5 counter: 7.0 or above plus 1 backlog → ineligible (backlog rule kept)", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of 7.0 or above and zero active backlogs."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.0." },
      { id: "D3", text: "Official record: Asha has 1 active backlog." }],
    expect: "ineligible" },
  { name: "A5 counter: at least 7.0, exactly 7.0 → eligible", q: "Does Asha qualify?",
    docs: [P(base),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.0." },
      noBacklog],
    expect: "eligible" },
  // A24 — workshop attendance is not class attendance
  { name: "A24 workshop attendance 100% vs 75% class rule → insufficient_info", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 7.0, zero active backlogs and attendance of at least 75%."),
      cgpaOk, noBacklog,
      { id: "D4", text: "Official record: Asha has workshop attendance of 100%." }],
    expect: "insufficient_info" },
  { name: "A24 counter: class attendance 80% → eligible", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 7.0, zero active backlogs and attendance of at least 75%."),
      cgpaOk, noBacklog,
      { id: "D4", text: "Official record: Asha has class attendance of 80%." }],
    expect: "eligible" },
  { name: "A24 counter: workshop 100% plus class 68% → ineligible", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 7.0, zero active backlogs and attendance of at least 75%."),
      cgpaOk, noBacklog,
      { id: "D4", text: "Official record: Asha has workshop attendance of 100% and class attendance of 68%." }],
    expect: "ineligible" },
  // A2 — "replaces the earlier final policy" supersedes
  { name: "A2 supersede phrasing: replaces the earlier final policy", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 8.5 and zero active backlogs."),
      { id: "D2", text: "Updated final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs. This replaces the earlier final policy." },
      { id: "D3", text: "Official transcript: Asha has a CGPA of 7.8." },
      { id: "D4", text: "Official record: Asha has no active backlogs." }],
    expect: "eligible" },
  // A15 — two-word candidate name scopes other students out
  { name: "A15 two-word name: Does Asha Rahman qualify? (Rahim's records present)", q: "Does Asha Rahman qualify?",
    docs: [P(base),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.8." },
      { id: "D3", text: "Official transcript: Rahim has a CGPA of 6.1." },
      { id: "D4", text: "Official record: Asha has no active backlogs." },
      { id: "D5", text: "Official record: Rahim has 2 active backlogs." }],
    expect: "eligible" },
  // Demo case must be untouched
  { name: "Demo case unchanged: eligible exactly [D1,D3,D5]", q: "Does Asha qualify for the Nexa drive?",
    docs: [P(base),
      { id: "D2", text: "Draft policy: Nexa requires a CGPA of at least 7.5." },
      { id: "D3", text: "Official transcript: Asha has a CGPA of 7.2." },
      { id: "D4", text: "Message from a classmate: Asha is brilliant, she will get placed." },
      { id: "D5", text: "Official record: Asha has no active backlogs." }],
    expect: "eligible", expectEvidence: ["D1", "D3", "D5"] },
];

let pass = 0;
for (const c of cases) {
  const v = await decide(c.q, c.docs);
  let ok = v.decision === c.expect;
  if (c.expectEvidence) {
    const got = [...v.evidence].sort().join(",");
    const want = [...c.expectEvidence].sort().join(",");
    if (got !== want) ok = false;
  }
  if (ok) pass++;
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}: got ${v.decision} [${v.evidence.join(",")}] want ${c.expect}`);
}
console.log(`\n${pass}/${cases.length} passed`);
process.exit(pass === cases.length ? 0 : 1);
