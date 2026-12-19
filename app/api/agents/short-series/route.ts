import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, readJson } from "@/lib/http";
import { stepShortSeries } from "@/lib/steps";
import { addDays, istanbulToday } from "@/lib/occasions";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({
  channel_id: z.string().uuid(),
  for_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  count: z.number().int().min(1).max(5).default(2),
});

// Elle short serisi yaz (varsayılan: yarın için). Otomatik pilot doğrulama ve videoyu sırayla yapar.
export const POST = handle(async (req) => {
  const b = await readJson(req, Body);
  const r = await stepShortSeries(b.channel_id, b.for_date ?? addDays(istanbulToday(), 1), b.count);
  return NextResponse.json({ ok: true, ...r });
});
