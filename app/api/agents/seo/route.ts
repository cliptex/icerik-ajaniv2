import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, readJson } from "@/lib/http";
import { stepSeoLong, stepSeoShort } from "@/lib/steps";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z
  .object({ script_id: z.string().uuid().optional(), short_id: z.string().uuid().optional() })
  .refine((b) => b.script_id || b.short_id, "script_id veya short_id gerekli");

export const POST = handle(async (req) => {
  const b = await readJson(req, Body);
  const r = b.short_id ? await stepSeoShort(b.short_id) : await stepSeoLong(b.script_id!);
  return NextResponse.json({ ok: true, ...r });
});
