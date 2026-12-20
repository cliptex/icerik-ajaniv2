import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";
import { markUploaded, remindTime } from "@/lib/cleanup";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

// GET: konu + iddialar + senaryolar
export async function GET(_req: Request, { params: p }: Ctx) {
  const params = await p;
  const [topic, claims, scripts] = await Promise.all([
    db().from("topics").select("*").eq("id", params.id).single(),
    db().from("claims").select("*").eq("topic_id", params.id).order("created_at"),
    db().from("scripts").select("*").eq("topic_id", params.id).order("version", { ascending: false }),
  ]);
  if (topic.error) return fail("Konu bulunamadı", 404);
  return NextResponse.json({
    ok: true,
    topic: topic.data,
    claims: claims.data ?? [],
    scripts: scripts.data ?? [],
  });
}

// PATCH: Onayla / Ele / Adaylara geri al / Yüklenecek / Yüklendi
const Patch = z.object({
  action: z.enum(["approve", "reject", "reset", "plan", "unplan", "uploaded"]),
  notes: z.string().max(1000).optional(),
});

export async function PATCH(req: Request, { params: p }: Ctx) {
  const params = await p;
  const parsed = Patch.safeParse(await req.json());
  if (!parsed.success) return fail(parsed.error.message);
  const { action } = parsed.data;

  if (action === "uploaded") {
    // Dosyalar (video, kapak, sesler) silinir, konu "Yayında"ya geçer
    try { await markUploaded(params.id); } catch (e) { return fail((e as Error).message, 500); }
    const { data } = await db().from("topics").select("*").eq("id", params.id).single();
    return NextResponse.json({ ok: true, topic: data });
  }

  // Elle uzun video modunda kanal başına günlük video hakkı (daily_videos, varsayılan 1)
  // Elle modda doğrulanmış aday: tekrar doğrulanmadan doğrudan senaryoya geçer
  let approvedChecked = false;
  if (action === "approve") {
    const { data: t } = await db().from("topics").select("channel_id, status, checked_at").eq("id", params.id).single();
    const { data: ch } = t ? await db().from("channels").select("settings").eq("id", t.channel_id).single() : { data: null };
    const st = (ch?.settings ?? {}) as Record<string, unknown>;
    if (t && st.long_video === "manual") {
      approvedChecked = Boolean((t as { checked_at?: string | null }).checked_at) && t.status === "pending";
      const dayStart = new Date(new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10) + "T00:00:00+03:00").toISOString();
      const { count } = await db().from("topics").select("id", { count: "exact", head: true })
        .eq("channel_id", t.channel_id).gte("approved_at", dayStart).neq("status", "rejected");
      const quota = Number(st.daily_videos ?? 1);
      if ((count ?? 0) >= quota) return fail(`Bu kanal için bugün ${quota} video hakkı kullanıldı. Ayarlar'dan "Günlük video"yu artırabilirsin.`, 409);
    }
  }

  const update: Record<string, unknown> =
    action === "plan" ? { publish_state: "planned", remind_at: remindTime().toISOString(), reminded_at: null }
    : action === "unplan" ? { publish_state: null, remind_at: null, reminded_at: null }
    : { status: { approve: "approved", reject: "rejected", reset: "pending" }[action] };
  if (approvedChecked) Object.assign(update, { status: "verified", approved_at: new Date().toISOString() });
  if (parsed.data.notes !== undefined) update.notes = parsed.data.notes;

  const { data, error } = await db().from("topics").update(update).eq("id", params.id).select().single();
  if (error) return fail(error.message, 500);
  return NextResponse.json({ ok: true, topic: data });
}
