import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** GET /api/health — liveness check for judges and automated checkers. */
export async function GET() {
  return NextResponse.json({
    status: "ok",
    service: "context-war",
    timestamp: new Date().toISOString(),
  });
}
