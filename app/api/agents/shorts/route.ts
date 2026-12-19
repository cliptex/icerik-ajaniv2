import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, readJson } from "@/lib/http";
import { stepShorts } from "@/lib/steps";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ script_id: z.string().uuid(), count: z.number().int().min(1).max(6).default(3) });

export const POST = handle(async (req) => {
  const { script_id, count } = await readJson(req, Body);
  return NextResponse.json({ ok: true, ...(await stepShorts(script_id, count)) });
});
