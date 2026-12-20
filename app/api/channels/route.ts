import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { handle, HttpError, readJson } from "@/lib/http";
import { channelLimit } from "@/lib/limits";

export const dynamic = "force-dynamic";

export const GET = handle(async () => {
  const [{ data, error }, limit, { data: yt }] = await Promise.all([
    db().from("channels").select("*").order("created_at"), channelLimit(),
    db().from("youtube_accounts").select("channel_id, youtube_title, youtube_channel_id, updated_at"),   // yenileme anahtarı asla dönmez
  ]);
  if (error) throw new Error(error.message);
  return NextResponse.json({ ok: true, channels: data, limit, youtube: yt ?? [] });
});

const Body = z.object({
  name: z.string().trim().min(2).max(60),
  niche: z.string().trim().min(3).max(200),
  evergreen: z.boolean().default(true),
  religious: z.boolean().default(false),
});

const slugify = (s: string) =>
  s.toLocaleLowerCase("tr").replace(/ı/g, "i").replace(/ğ/g, "g").replace(/ü/g, "u").replace(/ş/g, "s").replace(/ö/g, "o").replace(/ç/g, "c")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "kanal";

// Yeni kanal — kanal hakkı doluysa reddedilir (Ayarlar → Kanal hakkı ile yükseltilir)
export const POST = handle(async (req) => {
  const b = await readJson(req, Body);
  const { max, used } = await channelLimit();
  if (used >= max) throw new HttpError(`Kanal hakkı dolu (${used}/${max}). Ayarlar'dan kanal hakkını yükselt.`, 409);
  const { data, error } = await db().from("channels").insert({
    slug: `${slugify(b.name)}-${Date.now().toString(36).slice(-4)}`,
    name: b.name, niche: b.niche, target_length_min: 10,
    settings: {
      autopilot: false, // talimatı ve serileri yazınca açılır
      evergreen: b.evergreen, search_recency: b.evergreen ? "any" : "week", religious: b.religious,
      daily_videos: 1, daily_topics: 4, daily_shorts: 3, shorts_per_video: 1, short_series: [],
      trend_queries: { long: [b.niche], short: [b.niche] },
    },
  }).select().single();
  if (error) throw new Error(error.message);
  return NextResponse.json({ ok: true, channel: data });
});
