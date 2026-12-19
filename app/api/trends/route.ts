import { NextResponse } from "next/server";
import { handle, HttpError } from "@/lib/http";
import { latestTrend } from "@/lib/trends";

export const dynamic = "force-dynamic";

// GET /api/trends?channel_id=<id> → son uzun video ve short trend raporları
export const GET = handle(async (req) => {
  const channelId = new URL(req.url).searchParams.get("channel_id");
  if (!channelId) throw new HttpError("channel_id gerekli");
  const [long, short] = await Promise.all([latestTrend(channelId, "long"), latestTrend(channelId, "short")]);
  return NextResponse.json({ ok: true, long, short });
});
