import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";
import { deleteFiles, deleteShorts, topicFiles } from "@/lib/cleanup";

const Patch = z.object({
  name: z.string().min(2).optional(),
  niche: z.string().min(2).optional(),
  audience: z.string().nullable().optional(),
  tone: z.string().nullable().optional(),
  target_length_min: z.number().int().min(1).max(60).optional(),
  banned_topics: z.array(z.string()).optional(),
  preferred_sources: z.array(z.string()).optional(),
  settings: z.record(z.string(), z.unknown()).optional(), // mevcut ayarlarla birleştirilir
});

export async function PATCH(req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  const parsed = Patch.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return fail(parsed.error.message);
  const { settings, ...rest } = parsed.data;

  const update: Record<string, unknown> = { ...rest };
  if (settings) {
    const { data: cur } = await db().from("channels").select("settings").eq("id", params.id).single();
    update.settings = { ...(cur?.settings ?? {}), ...settings };
  }
  const { data, error } = await db().from("channels").update(update).eq("id", params.id).select().single();
  if (error) return fail(error.message, 500);
  return NextResponse.json({ ok: true, channel: data });
}

// DELETE: kanalı tüm konu, senaryo, short ve işleriyle siler. Gövdede kanal adı birebir yazılmalı.
export async function DELETE(req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  const body = (await req.json().catch(() => ({}))) as { confirm_name?: string };
  const { data: ch } = await db().from("channels").select("id, name").eq("id", params.id).single();
  if (!ch) return fail("Kanal bulunamadı", 404);
  if (body.confirm_name !== ch.name) return fail("Silmek için kanal adını birebir yaz", 400);
  // Önce depodaki dosyalar (veritabanı kayıtları cascade ile silinir)
  const { data: topics } = await db().from("topics").select("id").eq("channel_id", ch.id);
  try {
    for (const t of topics ?? []) await deleteFiles(await topicFiles(t.id));
    const { data: shorts } = await db().from("shorts").select("id, channel_id, title").eq("channel_id", ch.id).eq("kind", "standalone");
    await deleteShorts(shorts ?? [], false);
  } catch (e) {
    return fail(`Dosyalar silinemedi: ${(e as Error).message}`, 500);
  }
  const { error } = await db().from("channels").delete().eq("id", ch.id);
  if (error) return fail(error.message, 500);
  return NextResponse.json({ ok: true });
}
