import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { handle } from "@/lib/http";
import { buildDescription } from "@/lib/youtube-rules";
import type { Seo } from "@/lib/types";

export const dynamic = "force-dynamic";

const IN_PROGRESS = ["draft", "verified"];

// GET /api/shorts?channel_id=<id|all>&tab=<ready|progress|uploaded|all>
// Bağımsız short serileri + render işleri + YouTube'a yapıştırılacak açıklamalar
export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const channelId = url.searchParams.get("channel_id") || "all";
  const tab = url.searchParams.get("tab") || "ready";

  let q = db().from("shorts").select("*").eq("kind", "standalone")
    .order("for_date", { ascending: tab !== "uploaded" }).order("created_at").limit(120);
  let cq = db().from("shorts").select("status").eq("kind", "standalone");
  if (channelId !== "all") { q = q.eq("channel_id", channelId); cq = cq.eq("channel_id", channelId); }
  if (tab === "ready") q = q.eq("status", "ready");
  else if (tab === "progress") q = q.in("status", IN_PROGRESS);
  else if (tab === "uploaded") q = q.eq("status", "uploaded");
  else if (tab === "none") q = q.limit(0); // yalnızca sayılar (menü rozeti)

  const [{ data, error }, { data: all }] = await Promise.all([q, cq.limit(3000)]);
  if (error) throw new Error(error.message);
  const shorts = data ?? [];
  const ids = shorts.map((s) => s.id);
  const { data: jobs } = ids.length
    ? await db().from("render_jobs").select("*").in("short_id", ids).order("created_at", { ascending: false })
    : { data: [] };

  const descriptions: Record<string, string> = {};
  for (const s of shorts) {
    const src = (s.source_ref ?? {}) as { label?: string };
    const base = buildDescription(s.seo as Partial<Seo>, true);
    // Kaynak satırı açıklamada yoksa ekle (dini içerikte güven ve SEO için)
    descriptions[s.id] = src.label && !base.includes(src.label) ? `${base}\n\nKaynak: ${src.label}`.slice(0, 4900) : base;
  }
  const counts: Record<string, number> = { ready: 0, progress: 0, uploaded: 0 };
  for (const r of all ?? []) {
    if (r.status === "ready") counts.ready++;
    else if (IN_PROGRESS.includes(r.status)) counts.progress++;
    else if (r.status === "uploaded") counts.uploaded++;
  }
  return NextResponse.json({ ok: true, shorts, jobs: jobs ?? [], descriptions, counts });
});
