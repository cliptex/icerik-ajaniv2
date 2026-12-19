import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, readJson } from "@/lib/http";
import { stepVerify } from "@/lib/steps";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ topic_id: z.string().uuid() });

export const POST = handle(async (req) => {
  const { topic_id } = await readJson(req, Body);
  return NextResponse.json({ ok: true, ...(await stepVerify(topic_id)) });
});
