import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Açılış bildirimi: verilen zamandan (son giriş) bu yana olanların özeti. */
export const GET = handle(async (req) => {
  const raw = new URL(req.url).searchParams.get("t");
  const t = raw && !Number.isNaN(Date.parse(raw)) ? new Date(raw) : new Date(Date.now() - 86400e3);
  // En fazla 14 gün geriye bak
  const since = new Date(Math.max(t.getTime(), Date.now() - 14 * 86400e3)).toISOString();

  const count = (q: PromiseLike<{ count: number | null }>) => Promise.resolve(q).then((r) => r.count ?? 0);
  const [researched, approved, ready, longs, shorts, errors, uploaded, readyList] = await Promise.all([
    count(db().from("topics").select("id", { count: "exact", head: true }).gte("created_at", since)),
    count(db().from("topics").select("id", { count: "exact", head: true }).gte("approved_at", since)),
    count(db().from("topics").select("id", { count: "exact", head: true }).eq("status", "ready").gte("ready_at", since)),
    count(db().from("render_jobs").select("id", { count: "exact", head: true }).eq("kind", "long").eq("status", "done").gte("updated_at", since)),
    count(db().from("render_jobs").select("id", { count: "exact", head: true }).eq("kind", "short").eq("status", "done").gte("updated_at", since)),
    count(db().from("agent_runs").select("id", { count: "exact", head: true }).eq("ok", false).gte("created_at", since)),
    count(db().from("topics").select("id", { count: "exact", head: true }).gte("uploaded_at", since)),
    db().from("topics").select("id, title").eq("status", "ready").gte("ready_at", since).order("ready_at", { ascending: false }).limit(3),
  ]);
  return NextResponse.json({
    ok: true, since,
    researched, approved, ready, longs, shorts, errors, uploaded,
    readyTitles: (readyList.data ?? []).map((r) => r.title),
  });
});
