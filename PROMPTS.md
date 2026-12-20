# PROMPTS.md — AI-usage log

How AI was used to build Context War during the KLYMB.AI Vibe Code
Hackathon (18–20 Dec 2026). Entries summarise the major prompts and
what changed because of them — deliberate steering, not blind
copy-paste. (Add timestamps / further entries as the build continues.)

## 1. Problem selection

> "Here are the three problem statements and the scoring. I'm solo,
> Full Stack + AI automation. Which problem gives the best expected
> score in 48 hours, and why?"

Outcome: Problem 1 (Context War). One endpoint, deterministic
scoring, and the evidence formula (120 × matching ÷ (submitted +
expected)) means the winning move is *minimal exact citations* — a
design constraint that shaped everything after.

## 2. Architecture

> "Design the engine so an invalid response can never be returned,
> and evidence is provably minimal. Assume the LLM may be unavailable
> or wrong."

Outcome: hybrid design — deterministic rule engine first (authority
ordering: final > draft, correction > original, record > message),
LLM only as a rescue path for unparseable phrasing, then a validator
(1–5 distinct in-packet IDs) and a greedy evidence minimizer that
drops any citation whose removal doesn't change the decision.

## 3. Spec extraction

> "Fetch the exact spec from the hackathon page — request/response
> schema, demo case, scoring, rules — and flag anything that differs
> from my plan."

Outcome: confirmed `POST /api/context-war`, decision enum
`eligible / ineligible / insufficient_info`, evidence 1–5 distinct
IDs; duplicate/unknown/>5 invalidates the response. Demo case must
return `eligible` with exactly D1, D3, D5.

## 4. Engine implementation

> "Implement the deterministic engine: classify documents (final
> policy / draft / correction / record / message), extract
> requirements and facts, resolve conflicts by authority, construct
> the smallest proof set. A proven disqualifier alone decides
> ineligible; missing or equal-authority-conflicting evidence is
> insufficient_info."

Outcome: `lib/engine.ts`. Requirement/fact extraction covers CGPA,
active backlogs and attendance thresholds (later widened — see §9);
the structure generalises to further criteria via the LLM path.

## 5. Test design

> "Write self-tests for the failure modes the problem statement
> warns about: outdated draft policy, official correction, proven
> disqualifier, missing evidence, equal-authority conflict,
> misleading message, a single changed fact reversing the answer,
> and a packet stuffed with irrelevant records. Assert exact
> evidence sets, not just decisions."

Outcome: `tests/run-tests.mts` — 9 cases (the changed-fact case is a
pair, 7.0 vs 6.9). Exact-set assertions caught a real bug: a
friend's message quoting "CGPA 9.0" was initially classified as a
policy. Fix: messages are classified before policies, and a policy
must use requirement language ("requires / minimum / at least").

## 6. API hardening

> "Make the endpoint tolerant of harness field-name variants
> (caseId, records, content…) but return exactly
> {decision, evidence} by default; only add explanation fields when
> the caller asks."

Outcome: `app/api/context-war/route.ts`; the demo page opts into
`explain: true`, judges get the spec-exact shape.

## 7. Demo page

> "Build a clean, mobile-friendly demo: paste a packet, see the
> decision, evidence chips, the deciding rule in one line, and the
> cited records highlighted. Include the demo case and three
> instructive samples."

Outcome: `app/page.tsx` with four built-in samples (demo,
correction, disqualifier, missing evidence).

## 8. Verification

> "Install, run the tests, production-build, start the server and
> curl the official demo case. Show me the exact request/response."

Outcome: all 9 tests pass; `next build` clean; demo case returns
`{"decision":"eligible","evidence":["D1","D3","D5"]}` — the
100-point answer from the problem statement.

## 9. Stress test + residual-gap audit (19 Dec)

> "Probe the engine beyond the demo case: branch and graduation-year
> restrictions, superseding final policies, numeric corrections,
> Class 10/12 percentages, worded thresholds — then audit what is
> still missing: attendance, multiple companies, records about a
> different candidate, percentage-vs-CGPA scale, application
> deadlines, unusual IDs, two candidates, OR conditions, rounding,
> backlog cleared after the deadline. Fix only what is cheap and
> safe; re-verify the original tests and demo case unchanged."

Outcome: extraction widened (branch, graduation year, Class 10/12,
aggregate percentage, deadlines, OR alternatives, candidate/company
scoping, "corrected to X" values); 12/12 stress cases and 13/13
audit cases pass, original 9/9 tests and the demo verdict
(`eligible`, `["D1","D3","D5"]`) unchanged.

## 10. Polish round — completeness features (19 Dec)

> "Make it feel complete without touching the decision logic: more
> labelled demo samples (branch restriction, superseding policy,
> conflicting records), a clearer 'why this decision' panel showing
> which records were set aside and why, a health endpoint, favicon
> and social-preview metadata, CI running the tests on every push
> with a README badge, and documented Gemini free-tier env values
> for the LLM rescue path. Default API response must stay exactly
> {decision, evidence}."

Outcome: 7 labelled samples; explain-mode `notes` (draft/superseded/
message set-asides) shown in the demo; `GET /api/health`; SVG
favicon + OpenGraph/Twitter metadata; Gemini env values documented.
A GitHub Actions workflow was prepared locally but could not be
pushed (the GitHub App lacked workflow-push permission), so it is
not in the repo and no CI badge is shown in the README; tests are
run locally. Engine logic untouched; 9/9 tests, 13/13 audit cases
and the demo verdict unchanged.

## 11. Final audit fixes (20 Dec)

> "Audit the engine with fresh adversarial phrasings before the
> submission deadline; fix the medium-severity misses only if the
> original tests, audit cases and demo verdict stay unchanged."

Outcome: backlog extraction now lets the latest explicit mention
win ("no backlog was cleared" is not "no backlogs"); a draft
correction no longer overrides an official record; branch-specific
CGPA exceptions ("except CSE students who need 6.5") apply when the
branch is known; a speaking department ("the IT department
confirms …") is not read as the student's branch; "CGPA above 7.0"
is strict while "at least / or above" stay inclusive; workshop
attendance does not satisfy a class-attendance rule; "replaces the
earlier final policy" supersedes; two-word candidate names scope
records correctly. New cases in `tests/fix-preview-cases.mts`;
9/9 tests, 13/13 audit cases and the demo verdict unchanged.

## Notes

- No API keys or personal data were given to any AI tool or
  committed to the repo; the optional LLM key is read from
  environment variables only.
- All student/company data in demos and tests is fictional.
- Nothing pre-built was reused beyond standard libraries
  (Next.js, React, TypeScript, tsx).
