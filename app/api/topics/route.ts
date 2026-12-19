import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

// GET /api/topics?channel_id=<id|all>&status=<durum|all>
// Yanıtta her durum için sayılar da döner (sekme rozetleri için)
export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const channelId = url.searchParams.get("channel_id") || "all";
  const status = url.searchParams.get("status") || "all";

  let q = db().from("topics").select("*").order("updated_at", { ascending: false }).limit(200);
  let cq = db().from("topics").select("status");
  if (channelId !== "all") { q = q.eq("channel_id", channelId); cq = cq.eq("channel_id", channelId); }
  if (status !== "all") q = q.eq("status", status);

  const [{ data, error }, { data: all }] = await Promise.all([q, cq.limit(2000)]);
  if (error) throw new Error(error.message);
  // Her konunun en güncel senaryosu (paket bağlantısı için)
  const ids = (data ?? []).map((t) => t.id);
  const { data: scripts } = ids.length
    ? await db().from("scripts").select("id, topic_id, version").in("topic_id", ids).order("version", { ascending: false })
    : { data: [] };
  const scriptOf = new Map<string, string>();
  for (const s of scripts ?? []) if (!scriptOf.has(s.topic_id)) scriptOf.set(s.topic_id, s.id);
  const topics = (data ?? []).map((t) => ({ ...t, script_id: scriptOf.get(t.id) ?? null }));
  const counts: Record<string, number> = {};
  for (const r of all ?? []) counts[r.status] = (counts[r.status] ?? 0) + 1;
  return NextResponse.json({ ok: true, topics, counts });
});
