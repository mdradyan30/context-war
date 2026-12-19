# Context War — Placement Eligibility Agent

[![tests](https://github.com/mdradyan30/context-war/actions/workflows/test.yml/badge.svg)](https://github.com/mdradyan30/context-war/actions/workflows/test.yml)

**KLYMB.AI Vibe Code Hackathon 2026 · Problem 1 · Solo entry by Md Radyan**

**Live demo:** https://context-war-mdradyan30-4922s-projects.vercel.app
**Live API:** `POST https://context-war-mdradyan30-4922s-projects.vercel.app/api/context-war`

Thirty records, one question: does the student qualify for the drive?
Context War reads the final policy, official student records and any
corrections, then returns a decision with the **smallest set of records
that proves it** — at most five citations, because evidence points
reward minimal, exact proof.

## How it decides

1. **Authority ordering.** A final policy replaces its draft. An official
   correction replaces the earlier record. Official records outrank
   messages and claims, however persuasive.
2. **Disqualifier first.** One proven disqualifier (e.g. an active
   backlog when the policy demands zero) is enough for `ineligible`,
   cited with just the policy and the violating record.
3. **Honest uncertainty.** Missing evidence, or conflicting records of
   equal authority, return `insufficient_info` instead of a guess.
4. **Smallest proof.** For `eligible`, each requirement is proven once.
   Unrelated records in the packet are never cited.
5. **Never invalid.** A deterministic validator guarantees the response
   always contains 1–5 distinct IDs that exist in the packet.
   Duplicate, unknown or extra IDs cannot leave the API.

The engine is hybrid: a deterministic rule engine (authority ranking,
requirement/fact extraction, minimal-evidence construction) answers
confidently on its own; an optional LLM (any OpenAI-compatible
endpoint, configured by environment variables) is consulted only when
the packet's wording defeats the parser, and its answer still passes
through the validator and an evidence minimizer that drops citations
whose removal doesn't change the decision. If the LLM is unavailable,
the deterministic answer is returned — the API always replies with
valid JSON.

## API

`POST /api/context-war`

Request — a case ID, a question and the documents packet:

```json
{
  "case_id": "demo-1",
  "question": "Does Asha qualify for the Nexa drive?",
  "documents": [
    { "id": "D1", "text": "Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs." },
    { "id": "D2", "text": "Draft policy: Nexa requires a CGPA of at least 7.5." },
    { "id": "D3", "text": "Official transcript: Asha has a CGPA of 7.2." },
    { "id": "D5", "text": "Official record: Asha has no active backlogs." }
  ]
}
```

Response:

```json
{ "decision": "eligible", "evidence": ["D1", "D3", "D5"] }
```

`decision` is one of `eligible`, `ineligible`, `insufficient_info`;
`evidence` holds 1–5 distinct document IDs from the packet.
Field-name variants (`caseId`, `records`, `content`, …) are accepted,
and passing `"explain": true` additionally returns `case_id`, a
one-line `explanation`, which engine path answered, and `notes`
explaining which records were set aside and why (used by the demo
page; omitted by default to match the spec exactly).

`GET /api/health` returns
`{"status":"ok","service":"context-war","timestamp":"…"}` for
liveness checks.

## Demo page

The home page is a working demo: paste a packet (one record per line,
`ID | text`), run it, and the verdict, cited records and a "why this
decision" panel are shown — the deciding rule, which records were set
aside (draft, superseded policy, message/claim) and why, and which
engine path answered. Cited records are highlighted in the packet.
Seven labelled sample cases are built in, each showing its expected
verdict: the demo case, a correction, a proven disqualifier, missing
evidence, a branch restriction, a superseding policy, and conflicting
records of equal authority.

## Run locally

```bash
npm install
npm test        # 9 self-test cases, deterministic path, no key needed
npm run test:audit  # 13 adversarial audit cases
npm run dev     # http://localhost:3000
```

## Deploy (Vercel)

1. Push this repo to GitHub (public).
2. Import it in Vercel — framework preset **Next.js**, no build
   settings to change.
3. Optional environment variables (Project → Settings → Environment
   Variables) to enable the LLM rescue path — any OpenAI-compatible
   chat-completions endpoint works. For Google Gemini's free tier
   (key from Google AI Studio), set exactly:
   - `LLM_API_KEY` — your Gemini API key (never commit it)
   - `LLM_BASE_URL` — `https://generativelanguage.googleapis.com/v1beta/openai/`
   - `LLM_MODEL` — `gemini-2.5-flash`
   (Defaults without these: OpenAI base URL, `gpt-4o-mini`, and the
   rescue path stays off until a key is present. If the key or its
   free-tier quota runs out, the deterministic engine answers alone —
   the API never breaks.)
4. Deploy, then verify:
   `curl -X POST https://<your-app>.vercel.app/api/context-war -H 'Content-Type: application/json' -d '{"case_id":"demo-1","question":"Does Asha qualify?","documents":[{"id":"D1","text":"Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs."},{"id":"D3","text":"Official transcript: Asha has a CGPA of 7.2."},{"id":"D5","text":"Official record: Asha has no active backlogs."}]}'`
   → `{"decision":"eligible","evidence":["D1","D3","D5"]}`

Without the env vars the app still works fully on the deterministic
engine — the LLM only widens the range of phrasings it can read.

## Tests

CI (`.github/workflows/test.yml`) runs the tests, the audit cases
and a production build on every push. `npm test` runs nine cases covering: the official demo case, an
official correction overriding an earlier record, a proven
disqualifier, missing evidence, equal-authority conflict, a misleading
message, a single changed fact flipping the answer (7.0 vs 6.9), and
a packet stuffed with 24 irrelevant records. Every case also asserts
spec validity (1–5 distinct, in-packet IDs).

## Disclosure

Built during the hackathon window (18–20 Dec 2026) with AI assistance
— see `PROMPTS.md` for the AI-usage log. Nothing pre-built was
reused beyond standard open-source libraries (Next.js, React,
TypeScript). All names, companies and records in the demo and tests
are fictional. No API keys or personal details are in this repo;
the optional LLM key lives only in environment variables.
