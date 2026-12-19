import { NextResponse } from "next/server";
import { waitUntil } from "@vercel/functions";
import { runStepHoldingLock, tryLock } from "@/lib/autopilot";
import { handle } from "@/lib/http";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// Panel "Şimdi çalıştır": adımı ARKA PLANDA başlatır ve hemen döner.
// Tarayıcı /api/autopilot/status ile ilerlemeyi izler — bağlantı kopsa da iş devam eder.
export const POST = handle(async () => {
  if (!(await tryLock())) return NextResponse.json({ ok: true, started: false, busy: true });
  waitUntil(runStepHoldingLock());
  return NextResponse.json({ ok: true, started: true });
});
