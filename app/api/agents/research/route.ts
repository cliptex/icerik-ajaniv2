import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, readJson } from "@/lib/http";
import { researchTopics } from "@/lib/pipeline";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({
  channel_id: z.string().uuid(),
  count: z.number().int().min(1).max(15).default(5),
  focus: z.string().max(500).optional(),
});

export const POST = handle(async (req) => {
  const { channel_id, count, focus } = await readJson(req, Body);
  const result = await researchTopics(channel_id, count, focus);
  return NextResponse.json({ ok: true, ...result });
});
