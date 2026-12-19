"use client";

import { useMemo, useState } from "react";

interface Doc { id: string; text: string }
interface Result {
  decision: string;
  evidence: string[];
  explanation: string;
  source: string;
}

const SAMPLES: { name: string; question: string; packet: string }[] = [
  {
    name: "Demo case",
    question: "Does Asha qualify for the Nexa drive?",
    packet: [
      "D1 | Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs.",
      "D2 | Draft policy: Nexa requires a CGPA of at least 7.5.",
      "D3 | Official transcript: Asha has a CGPA of 7.2.",
      "D4 | Message from a classmate: Asha will definitely get placed, she is brilliant.",
      "D5 | Official record: Asha has no active backlogs.",
      "D6 | Canteen menu for Friday: biryani and raita.",
    ].join("\n"),
  },
  {
    name: "Correction wins",
    question: "Does Rahim qualify for the Nexa drive?",
    packet: [
      "D1 | Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs.",
      "D2 | Official record: Rahim has a CGPA of 8.1.",
      "D3 | Official record: Rahim has 1 active backlog.",
      "D4 | Official correction: the backlog entry for Rahim was a data-entry error; he has no active backlogs.",
    ].join("\n"),
  },
  {
    name: "Proven disqualifier",
    question: "Does Meera qualify for the Nexa drive?",
    packet: [
      "D1 | Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs.",
      "D2 | Official transcript: Meera has a CGPA of 9.4.",
      "D3 | Message from a friend: Meera is eligible, trust me.",
      "D4 | Official record: Meera has 2 active backlogs.",
    ].join("\n"),
  },
  {
    name: "Missing evidence",
    question: "Does Tanvir qualify for the Nexa drive?",
    packet: [
      "D1 | Final policy: Nexa requires a CGPA of at least 7.0 and zero active backlogs.",
      "D2 | Official transcript: Tanvir has a CGPA of 7.9.",
      "D3 | Library notice: books are due on Monday.",
    ].join("\n"),
  },
];

function parsePacket(raw: string): Doc[] {
  return raw
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line, i) => {
      const m = line.match(/^\[?([A-Za-z0-9_-]+)\]?\s*[|:\-]\s*(.+)$/);
      return m ? { id: m[1], text: m[2] } : { id: `D${i + 1}`, text: line };
    });
}

export default function Home() {
  const [question, setQuestion] = useState(SAMPLES[0].question);
  const [packet, setPacket] = useState(SAMPLES[0].packet);
  const [result, setResult] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const docs = useMemo(() => parsePacket(packet), [packet]);

  async function run() {
    setBusy(true);
    setError("");
    try {
      const res = await fetch("/api/context-war", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          case_id: "demo",
          question,
          documents: docs,
          explain: true,
        }),
      });
      if (!res.ok) throw new Error(`API returned ${res.status}`);
      setResult((await res.json()) as Result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="wrap">
      <span className="badge">KLYMB.AI Vibe Code Hackathon · Problem 1</span>
      <h1>Context <span className="war">War</span></h1>
      <p className="sub">
        Thirty records, one question: does the student qualify? The agent reads the
        final policy, official records and corrections — ignoring drafts and
        misleading messages — and cites the <b>smallest set of records that proves
        the answer</b>, never more than five.
      </p>

      <div className="grid">
        <section className="panel">
          <h2>Case packet</h2>
          <label htmlFor="q">Question</label>
          <input id="q" type="text" value={question} onChange={(e) => setQuestion(e.target.value)} />
          <label htmlFor="p">Records — one per line, as <code>ID | text</code></label>
          <textarea id="p" value={packet} onChange={(e) => setPacket(e.target.value)} spellCheck={false} />
          <button onClick={run} disabled={busy || docs.length === 0}>
            {busy ? "Deciding…" : "Decide with proof"}
          </button>
          <div className="samples">
            {SAMPLES.map((s) => (
              <button
                key={s.name}
                onClick={() => {
                  setQuestion(s.question);
                  setPacket(s.packet);
                  setResult(null);
                }}
              >
                {s.name}
              </button>
            ))}
          </div>
        </section>

        <section className="panel" aria-live="polite">
          <h2>Verdict</h2>
          {error && <p className="empty">{error}</p>}
          {!result && !error && (
            <p className="empty">
              Run a case to see the decision, the cited records, and the rule that
              decided it. Cited records light up below.
            </p>
          )}
          {result && (
            <>
              <div className={`decision ${result.decision}`}>
                {result.decision.replace("_", " ")}
              </div>
              <div className="chips">
                {result.evidence.map((id) => (
                  <span className="chip" key={id}>{id}</span>
                ))}
              </div>
              <p className="explain">{result.explanation}</p>
            </>
          )}
          <ul className="doclist">
            {docs.map((d) => (
              <li key={d.id} className={result?.evidence.includes(d.id) ? "cited" : ""}>
                <b>{d.id}</b>
                {d.text}
              </li>
            ))}
          </ul>
        </section>
      </div>

      <div className="rules">
        <div className="rule">
          <h3>Authority first</h3>
          <p>A final policy replaces its draft. An official correction replaces the earlier record. Messages never outrank records.</p>
        </div>
        <div className="rule">
          <h3>Smallest proof</h3>
          <p>Evidence points reward minimal citations, so the engine proves each requirement once and drops everything unrelated.</p>
        </div>
        <div className="rule">
          <h3>Never invalid</h3>
          <p>A deterministic validator guarantees 1–5 distinct IDs from the packet. Duplicate, unknown or extra IDs can never leave the API.</p>
        </div>
      </div>

      <footer>
        API: <code>POST /api/context-war</code> with{" "}
        <code>{`{"case_id","question","documents":[{"id","text"}]}`}</code> returns{" "}
        <code>{`{"decision","evidence"}`}</code>. Built solo during the hackathon
        with AI assistance; all data is fictional.
      </footer>
    </main>
  );
}
