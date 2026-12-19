import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, readJson } from "@/lib/http";
import { stepRisk } from "@/lib/steps";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ script_id: z.string().uuid() });

export const POST = handle(async (req) => {
  const { script_id } = await readJson(req, Body);
  return NextResponse.json({ ok: true, ...(await stepRisk(script_id)) });
});
