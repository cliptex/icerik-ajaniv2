import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

const TABS: Record<string, string[]> = {
  queue: ["queued", "rendering"],
  done: ["rendered", "uploaded"],
  failed: ["failed"],
};

// GET /api/productions?channel_id=<id|all>&tab=<queue|done|failed>
export const GET = handle(async (req) => {
  const url = new URL(req.url);
  const channelId = url.searchParams.get("channel_id") || "all";
  const tab = url.searchParams.get("tab") || "done";
  let q = db().from("productions").select("*").in("status", TABS[tab] ?? TABS.done);
  // Hazır / Yüklendi sekmesinde önce yüklenmeyi bekleyenler: "rendered" < "uploaded" (alfabetik),
  // böylece Yüklendi işaretlenen üretim listenin sonuna iner. Sıralama DB'de, limit yüklenmemişleri kesmesin.
  if (tab === "done") q = q.order("status", { ascending: true });
  q = q.order(tab === "done" ? "publish_at" : "created_at", { ascending: tab !== "done", nullsFirst: false }).limit(120);
  let cq = db().from("productions").select("status");
  if (channelId !== "all") { q = q.eq("channel_id", channelId); cq = cq.eq("channel_id", channelId); }
  const [{ data, error }, { data: all }] = await Promise.all([q, cq.limit(5000)]);
  if (error) throw new Error(error.message);
  const counts: Record<string, number> = { queue: 0, done: 0, failed: 0 };
  for (const r of all ?? []) for (const [k, v] of Object.entries(TABS)) if (v.includes(r.status)) counts[k]++;
  return NextResponse.json({ ok: true, items: data ?? [], counts });
});
