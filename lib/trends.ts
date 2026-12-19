import "server-only";
import { db } from "./supabase";
import type { TrendInsights, TrendReport } from "./types";

/** Kanalın en son trend raporu (yoksa null). */
export async function latestTrend(channelId: string, format: "long" | "short"): Promise<TrendReport | null> {
  const { data } = await db().from("trend_reports").select("*").eq("channel_id", channelId).eq("format", format)
    .order("created_at", { ascending: false }).limit(1).maybeSingle();
  return (data as TrendReport) ?? null;
}

/** Ajan girdisi için kısaltılmış içgörü (token tasarrufu). */
export function briefInsights(i: TrendInsights | undefined): Partial<TrendInsights> | null {
  if (!i || !Object.keys(i).length) return null;
  return {
    summary: i.summary,
    winning_topics: (i.winning_topics ?? []).slice(0, 6).map((t) => ({ topic: t.topic, why: t.why, examples: (t.examples ?? []).slice(0, 2) })),
    title_patterns: (i.title_patterns ?? []).slice(0, 8),
    hooks: (i.hooks ?? []).slice(0, 6),
    ideal_length_min: i.ideal_length_min,
    ideal_length_sec: i.ideal_length_sec,
    keywords: (i.keywords ?? []).slice(0, 15),
    avoid: (i.avoid ?? []).slice(0, 6),
    content_ideas: (i.content_ideas ?? []).slice(0, 8),
  };
}

export const TREND_TTL_MS = 7 * 24 * 3600e3;

export function trendStale(r: TrendReport | null): boolean {
  return !r || Date.now() - new Date(r.created_at).getTime() > TREND_TTL_MS;
}
