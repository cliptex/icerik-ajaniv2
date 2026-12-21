import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";
import { driveDelete } from "@/lib/youtube-oauth";
import { deleteKaggleDataset } from "@/lib/kaggle";

export const dynamic = "force-dynamic";

const Patch = z.object({
  action: z.enum(["retry", "delete", "uploaded"]),
  youtube_url: z.string().max(200).optional(),
});

const ytIdOf = (u?: string) => u?.match(/(?:youtu\.be\/|v=|shorts\/)([\w-]{11})/)?.[1] ?? (u && /^[\w-]{11}$/.test(u) ? u : null);

// Dosyaları kaldırır (Supabase + Drive). Kayıt kalır ya da silinir, çağırana bağlı.
async function removeFiles(id: string): Promise<string | null> {
  const { data: row } = await db().from("productions").select("channel_id, video_path, thumb_path, drive_file_id").eq("id", id).single();
  if (!row) return null;
  const files = [row.video_path, row.thumb_path].filter((x): x is string => Boolean(x));
  if (files.length) await db().storage.from("media").remove(files); // best-effort: dosya yoksa sorun değil
  if (row.drive_file_id?.startsWith("kaggle:")) {
    try { await deleteKaggleDataset(row.drive_file_id); } catch (e) { return (e as Error).message; }
  } else if (row.drive_file_id) {
    const { data: acc } = await db().from("youtube_accounts").select("refresh_token").eq("channel_id", row.channel_id).maybeSingle();
    if (acc?.refresh_token) {
      try { await driveDelete(acc.refresh_token, row.drive_file_id); } catch (e) { return (e as Error).message; }
    }
  }
  return null;
}

// PATCH: yeniden dene / YouTube'a yüklendi (dosyalar silinir) / sil (YouTube'daki video silinmez)
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const parsed = Patch.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return fail(parsed.error.message);
  const { action, youtube_url } = parsed.data;

  if (action === "delete") {
    const warn = await removeFiles(id);
    const { error } = await db().from("productions").delete().eq("id", id);
    if (error) return fail(error.message, 500);
    return NextResponse.json({ ok: true, warning: warn });
  }
  if (action === "uploaded") {
    const warn = await removeFiles(id);
    const { error } = await db().from("productions").update({
      status: "uploaded", youtube_id: ytIdOf(youtube_url), video_path: null, drive_file_id: null, drive_link: null,
    }).eq("id", id);
    if (error) return fail(error.message, 500);
    return NextResponse.json({ ok: true, warning: warn });
  }
  const { error } = await db().from("productions").update({ status: "queued", attempts: 0, error: null }).eq("id", id).eq("status", "failed");
  if (error) return fail(error.message, 500);
  return NextResponse.json({ ok: true });
}
