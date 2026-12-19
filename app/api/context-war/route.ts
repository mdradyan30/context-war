import { NextRequest, NextResponse } from "next/server";
import { decide, type Doc } from "@/lib/engine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/context-war
 *
 * Request (spec): a case ID, a question and the documents packet.
 * Field-name variants are accepted so different test harnesses work:
 *   { "case_id": "C1", "question": "...", "documents": [{ "id": "D1", "text": "..." }] }
 *
 * Response (spec): { "decision": "...", "evidence": ["D1", ...] }
 * Pass "explain": true to also receive case_id, explanation and source
 * (used by the demo page; omitted by default to match the spec exactly).
 */
export async function POST(req: NextRequest) {
  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error("bad body");
  } catch {
    return NextResponse.json(
      { decision: "insufficient_info", evidence: [] },
      { status: 400 },
    );
  }

  const caseId = str(body.case_id) ?? str(body.caseId) ?? str(body.id) ?? null;
  const question = str(body.question) ?? "";
  const docs = parseDocuments(body);

  if (docs.length === 0) {
    return NextResponse.json({ decision: "insufficient_info", evidence: [] });
  }

  const verdict = await decide(question, docs);

  if (body.explain === true) {
    return NextResponse.json({
      case_id: caseId,
      decision: verdict.decision,
      evidence: verdict.evidence,
      explanation: verdict.explanation,
      source: verdict.source,
    });
  }
  return NextResponse.json({
    decision: verdict.decision,
    evidence: verdict.evidence,
  });
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

function parseDocuments(body: Record<string, unknown>): Doc[] {
  const raw =
    body.documents ?? body.packet ?? body.records ?? body.docs ?? body.context;
  const docs: Doc[] = [];

  const push = (id: unknown, text: unknown) => {
    const i = typeof id === "number" ? String(id) : str(id);
    const t = str(text);
    if (i && t && !docs.some((d) => d.id === i)) docs.push({ id: i, text: t });
  };

  if (Array.isArray(raw)) {
    raw.forEach((item, idx) => {
      if (typeof item === "string") {
        const m = item.match(/^\[?([A-Za-z0-9_-]+)\]?\s*[:\-]\s*([\s\S]+)$/);
        if (m) push(m[1], m[2]);
        else push(`D${idx + 1}`, item);
      } else if (item && typeof item === "object") {
        const o = item as Record<string, unknown>;
        push(
          o.id ?? o.doc_id ?? o.document_id ?? o.record_id ?? `D${idx + 1}`,
          o.text ?? o.content ?? o.body ?? o.record,
        );
      }
    });
  } else if (raw && typeof raw === "object") {
    for (const [id, text] of Object.entries(raw as Record<string, unknown>)) {
      push(id, typeof text === "string" ? text : JSON.stringify(text));
    }
  }
  return docs;
}
