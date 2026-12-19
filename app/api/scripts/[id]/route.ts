import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";
import { buildDescription } from "@/lib/youtube-rules";
import type { Seo } from "@/lib/types";

export const dynamic = "force-dynamic";

// Yükleme paketi: senaryo + konu + kanal + shorts + render işleri + YouTube'a yapıştırılacak açıklamalar
export async function GET(_req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  const script = await db().from("scripts").select("*").eq("id", params.id).single();
  if (script.error) return fail("Senaryo bulunamadı", 404);

  const [shorts, topic, channel, claims] = await Promise.all([
    db().from("shorts").select("*").eq("script_id", params.id).order("created_at"),
    db().from("topics").select("*").eq("id", script.data.topic_id).single(),
    db().from("channels").select("*").eq("id", script.data.channel_id).single(),
    db().from("claims").select("*").eq("topic_id", script.data.topic_id),
  ]);
  const shortIds = (shorts.data ?? []).map((s) => s.id);
  const { data: jobs } = await db()
    .from("render_jobs")
    .select("*")
    .or(`script_id.eq.${params.id}${shortIds.length ? `,short_id.in.(${shortIds.join(",")})` : ""}`)
    .order("created_at", { ascending: false });

  const all = jobs ?? [];
  const longJob = all.find((j) => j.kind === "long" && j.status === "done") ?? null;
  const descriptions: Record<string, string> = {
    long: buildDescription(script.data.seo as Partial<Seo>, false, longJob?.duration_sec),
  };
  for (const s of shorts.data ?? []) descriptions[s.id] = buildDescription(s.seo as Partial<Seo>, true);

  return NextResponse.json({
    ok: true,
    script: script.data,
    topic: topic.data,
    channel: channel.data,
    claims: claims.data ?? [],
    shorts: shorts.data ?? [],
    jobs: all,
    descriptions,
  });
}
