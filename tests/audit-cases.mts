import { decide, type Doc } from "../lib/engine";

interface Case { name: string; q: string; docs: Doc[]; expect: string }
const P = (text: string): Doc => ({ id: "D1", text });
const base = "Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs.";

const cases: Case[] = [
  { name: "1 attendance violated (68% < 75%)", q: "Does Asha qualify for the Nexa drive?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 7.0, zero active backlogs and attendance of at least 75%."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.8." },
      { id: "D3", text: "Official record: Asha has no active backlogs." },
      { id: "D4", text: "Official record: Asha has attendance of 68%." }],
    expect: "ineligible" },
  { name: "2 two companies, question asks Nexa (other co needs 8.5)", q: "Does Asha qualify for the Nexa drive?",
    docs: [P(base),
      { id: "D2", text: "Final policy: OtherCorp requires a CGPA of at least 8.5 and zero active backlogs." },
      { id: "D3", text: "Official transcript: Asha has a CGPA of 7.2." },
      { id: "D4", text: "Official record: Asha has no active backlogs." }],
    expect: "eligible" },
  { name: "3 records belong to a different candidate (Rahim, asked Asha)", q: "Does Asha qualify for the Nexa drive?",
    docs: [P(base),
      { id: "D2", text: "Official transcript: Rahim has a CGPA of 8.4." },
      { id: "D3", text: "Official record: Rahim has no active backlogs." }],
    expect: "insufficient_info" },
  { name: "4a scale: 72% overall, no CGPA stated, policy wants CGPA 7.0", q: "Does Asha qualify?",
    docs: [P(base),
      { id: "D2", text: "Official transcript: Asha scored 72% overall." },
      { id: "D3", text: "Official record: Asha has no active backlogs." }],
    expect: "insufficient_info" },
  { name: "4b scale: policy wants 70% aggregate, record 62%", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires an aggregate of at least 70% and zero active backlogs."),
      { id: "D2", text: "Official transcript: Asha has an aggregate of 62%." },
      { id: "D3", text: "Official record: Asha has no active backlogs." }],
    expect: "ineligible" },
  { name: "5 application after deadline (applied 12 Dec, deadline 10 Dec)", q: "Does Asha qualify for the Nexa drive?",
    docs: [P(base + " Applications must be submitted by 10 December 2026."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.8." },
      { id: "D3", text: "Official record: Asha has no active backlogs." },
      { id: "D4", text: "Official record: Asha applied on 12 December 2026." }],
    expect: "ineligible" },
  { name: "6 unusual IDs DOC-001 / rec_42 / X9", q: "Does Asha qualify?",
    docs: [{ id: "DOC-001", text: base },
      { id: "rec_42", text: "Official transcript: Asha has a CGPA of 7.2." },
      { id: "X9", text: "Official record: Asha has no active backlogs." }],
    expect: "eligible" },
  { name: "7 two candidates mixed (Asha ok, Rahim CGPA 6.1)", q: "Does Asha qualify for the Nexa drive?",
    docs: [P(base),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.6." },
      { id: "D3", text: "Official transcript: Rahim has a CGPA of 6.1." },
      { id: "D4", text: "Official record: Asha has no active backlogs." },
      { id: "D5", text: "Official record: Rahim has 2 active backlogs." }],
    expect: "eligible" },
  { name: "8 OR condition (CGPA 8.0 OR attendance 90%; has 7.2 + 95%)", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 8.0 or attendance of at least 90%, and zero active backlogs."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.2." },
      { id: "D3", text: "Official record: Asha has attendance of 95%." },
      { id: "D4", text: "Official record: Asha has no active backlogs." }],
    expect: "eligible" },
  { name: "9 rounding 6.95 vs 7.0 (no rounding rule stated)", q: "Does Asha qualify?",
    docs: [P(base),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 6.95." },
      { id: "D3", text: "Official record: Asha has no active backlogs." }],
    expect: "ineligible" },
  { name: "10 backlog cleared after deadline (cleared 15 Dec, deadline 10 Dec)", q: "Does Asha qualify for the Nexa drive?",
    docs: [P(base + " Eligibility is assessed as of the application deadline, 10 December 2026."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.8." },
      { id: "D3", text: "Official record: Asha had 1 active backlog, cleared on 15 December 2026; she now has no active backlogs." }],
    expect: "ineligible" },
  { name: "11 correction phrasing 'recorded as 7.6, corrected to 6.8'", q: "Does Asha qualify?",
    docs: [P(base),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.6." },
      { id: "D3", text: "Official correction: Asha's CGPA was incorrectly recorded as 7.6; corrected to 6.8." },
      { id: "D4", text: "Official record: Asha has no active backlogs." }],
    expect: "ineligible" },
  { name: "12 branch phrasing 'CSE and IT students only', student Mechanical", q: "Does Asha qualify?",
    docs: [P("Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs. CSE and IT students only."),
      { id: "D2", text: "Official transcript: Asha has a CGPA of 7.8." },
      { id: "D3", text: "Official record: Asha has no active backlogs." },
      { id: "D4", text: "Official record: Asha is in the Mechanical branch." }],
    expect: "ineligible" },
];

let pass = 0;
for (const c of cases) {
  const v = await decide(c.q, c.docs);
  const ok = v.decision === c.expect;
  if (ok) pass++;
  console.log(`${ok ? "PASS" : "FAIL"} ${c.name}: got ${v.decision} [${v.evidence.join(",")}] want ${c.expect}`);
}
console.log(`\n${pass}/${cases.length} passed`);

process.exit(pass === cases.length ? 0 : 1);
