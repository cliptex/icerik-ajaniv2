import "server-only";
import { z } from "zod";
import { runAgent } from "./agent";
import { db } from "./supabase";
import { getChannel } from "./http";
import { occasionsInput, trendBrief } from "./steps";

const Output = z.object({
  topics: z
    .array(
      z.object({
        title: z.string().min(3),
        angle: z.string().optional().default(""),
        summary: z.string().optional().default(""),
        why_now: z.string().optional().default(""),
        score: z.coerce.number().min(0).max(10).optional(),
        sources: z.array(z.object({ title: z.string().optional(), url: z.string().url() })).default([]),
      })
    )
    .min(1),
});

/** Research ajanını çalıştırıp konuları 'pending' olarak ekler. */
export async function researchTopics(channel_id: string, count: number, focus?: string) {
  const channel = await getChannel(channel_id);

  // Tekrar önermemesi için son 60 konunun başlığı
  const { data: recent } = await db()
    .from("topics")
    .select("title")
    .eq("channel_id", channel_id)
    .order("created_at", { ascending: false })
    .limit(60);

  const { data, usage, searched } = await runAgent({
    agent: "research",
    channel,
    input: {
      count,
      focus: focus ?? null,
      // Silinmiş eski konuların başlıkları da (settings.past_titles) tekrar önerilmesin
      exclude_titles: [
        ...(recent ?? []).map((t) => t.title),
        ...((channel.settings as Record<string, unknown>)?.past_titles as string[] | undefined ?? []),
      ].slice(0, 120),
      trend_insights: await trendBrief(channel_id, "long"),
      upcoming_occasions: occasionsInput(channel),
    },
    schema: Output,
    maxTokens: 6000,
  });

  const rows = data.topics.slice(0, count).map((t) => ({
    channel_id,
    title: t.title,
    angle: t.angle,
    summary: t.summary,
    why_now: t.why_now,
    score: t.score ?? null,
    // Gemini bazen kaynak listesini boş bırakır → arama sonuçlarından tamamla
    sources: t.sources?.length ? t.sources : searched.slice(0, 3),
    status: "pending",
  }));

  const { data: inserted, error } = await db().from("topics").insert(rows).select();
  if (error) throw new Error(error.message);
  return { topics: inserted, usage };
}
