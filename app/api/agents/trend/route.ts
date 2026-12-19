import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, readJson } from "@/lib/http";
import { stepTrend } from "@/lib/steps";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ channel_id: z.string().uuid(), format: z.enum(["long", "short"]) });

// YouTube'da nişte en hızlı izlenen videoları çekip kalıpları çıkarır
export const POST = handle(async (req) => {
  const { channel_id, format } = await readJson(req, Body);
  return NextResponse.json({ ok: true, ...(await stepTrend(channel_id, format)) });
});
