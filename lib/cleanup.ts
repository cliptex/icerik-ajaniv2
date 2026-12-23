/**
 * Konu temizliği ve yayın akışı (her cron turunda çalışır, ucuzdur).
 *
 *  - Elenen konular silinir; YALNIZCA editörün günlük onay kotası yüzünden elediği konular kalır
 *    (iyi konulardır, "Adaylara geri al" ile kullanılabilir).
 *  - Hazır olup 2 günden uzun süre "Yüklendi" işaretlenmeyen konu, dosyalarıyla birlikte silinir.
 *  - "Yüklendi" işaretlenen konunun dosyaları (video, kapak, ses) silinir; konu "Yayında"ya geçer (kayıt kalır).
 *  - Silinen konu başlıkları kanalın past_titles listesine yazılır: editör aynı konuyu tekrar önermesin.
 */
import { db, must } from "./supabase";

const BUCKET = "media";
const READY_TTL_MS = 2 * 24 * 3600e3;

/** Editörün "onay sınırı / kota doldu" gerekçesiyle eledikleri (silinmez). */
export const isQuotaReject = (notes: string | null | undefined) =>
  /onay\s*(sınır|limit|kota)|max[_ ]?approve|kontenjan|kota(sı)?\s*(dol|sınır|aş)|onay kotası/i.test(notes ?? "");

async function rememberTitles(rows: { channel_id: string; title: string }[]) {
  const byCh = new Map<string, string[]>();
  for (const r of rows) byCh.set(r.channel_id, [...(byCh.get(r.channel_id) ?? []), r.title]);
  for (const [chId, titles] of byCh) {
    const { data: ch } = await db().from("channels").select("settings").eq("id", chId).single();
    const settings = (ch?.settings ?? {}) as Record<string, unknown>;
    const past = [...titles, ...((settings.past_titles as string[] | undefined) ?? [])];
    await must(db().from("channels").update({ settings: { ...settings, past_titles: [...new Set(past)].slice(0, 300) } })
      .eq("id", chId), "geçmiş başlıkları kaydetme");
  }
}

/** Konunun depodaki tüm dosyaları (video, kapak, bölüm sesleri, short sesi). */
export async function topicFiles(topicId: string): Promise<string[]> {
  const { data: scripts } = await db().from("scripts").select("id").eq("topic_id", topicId);
  const sids = (scripts ?? []).map((s) => s.id);
  if (!sids.length) return [];
  const { data: shorts } = await db().from("shorts").select("id, audio_path").in("script_id", sids);
  const shIds = (shorts ?? []).map((s) => s.id);
  const [{ data: jobs1 }, { data: jobs2 }, { data: takes }] = await Promise.all([
    db().from("render_jobs").select("video_path, thumbnail_path").in("script_id", sids),
    shIds.length ? db().from("render_jobs").select("video_path, thumbnail_path").in("short_id", shIds) : Promise.resolve({ data: [] }),
    db().from("voice_takes").select("audio_path").in("script_id", sids),
  ]);
  const paths = [
    ...[...(jobs1 ?? []), ...(jobs2 ?? [])].flatMap((j) => [j.video_path, j.thumbnail_path]),
    ...(takes ?? []).map((t) => t.audio_path),
    ...(shorts ?? []).map((s) => s.audio_path),
  ].filter((p): p is string => typeof p === "string" && p.length > 0);
  return [...new Set(paths)];
}

export async function deleteFiles(paths: string[]) {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await db().storage.from(BUCKET).remove(paths.slice(i, i + 100));
    if (error) throw new Error(`dosya silme: ${error.message}`);
  }
}

/** Konuyu dosyalarıyla birlikte tamamen siler. */
export async function deleteTopic(topic: { id: string; channel_id: string; title: string }) {
  await deleteFiles(await topicFiles(topic.id));
  await rememberTitles([topic]);
  await must(db().from("topics").delete().eq("id", topic.id), "konu silme");
}

/** "Yüklendi": dosyaları sil, konuyu yayında olarak işaretle (kayıt ve başlık kalır). */
export async function markUploaded(topicId: string) {
  await deleteFiles(await topicFiles(topicId));
  const { data: scripts } = await db().from("scripts").select("id").eq("topic_id", topicId);
  const sids = (scripts ?? []).map((s) => s.id);
  if (sids.length) {
    // Silinen dosyalara işaret eden kayıtları temizle (panel kırık bağlantı göstermesin)
    await must(db().from("voice_takes").delete().in("script_id", sids), "ses kayıtlarını temizleme");
    await must(db().from("render_jobs").update({ video_path: null, thumbnail_path: null }).in("script_id", sids), "render yollarını temizleme");
    const { data: shorts } = await db().from("shorts").select("id").in("script_id", sids);
    const shIds = (shorts ?? []).map((s) => s.id);
    if (shIds.length) {
      await must(db().from("render_jobs").update({ video_path: null, thumbnail_path: null }).in("short_id", shIds), "short yollarını temizleme");
      await must(db().from("shorts").update({ audio_path: null }).in("id", shIds), "short sesini temizleme");
    }
  }
  await must(db().from("topics").update({
    status: "published", publish_state: "uploaded", uploaded_at: new Date().toISOString(), remind_at: null,
  }).eq("id", topicId), "yüklendi işaretleme");
}

/** İstanbul saatine göre hatırlatma zamanı: 17:00'den önce işaretlenirse 19:00, sonra 1 saat sonra. */
export function remindTime(now = new Date()): Date {
  const ist = new Date(now.getTime() + 3 * 3600e3); // UTC+3, yaz saati yok
  const h = ist.getUTCHours();
  if (h < 17) {
    const t = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate(), 19 - 3, 0));
    return t;
  }
  return new Date(now.getTime() + 3600e3);
}

export async function cleanupTopics(): Promise<string[]> {
  const out: string[] = [];
  // 1) Kota dışı nedenlerle elenenler
  const { data: rejected } = await db().from("topics").select("id, channel_id, title, notes").eq("status", "rejected").limit(500);
  const drop = (rejected ?? []).filter((t) => !isQuotaReject(t.notes));
  if (drop.length) {
    for (const t of drop) await deleteFiles(await topicFiles(t.id));
    await rememberTitles(drop);
    await must(db().from("topics").delete().in("id", drop.map((t) => t.id)), "elenenleri silme");
    out.push(`${drop.length} elenen konu silindi`);
  }
  // 2) 2 günden eski, "Yüklendi" işaretlenmemiş hazır konular
  const cutoff = new Date(Date.now() - READY_TTL_MS).toISOString();
  const { data: stale } = await db().from("topics").select("id, channel_id, title")
    .eq("status", "ready").lt("ready_at", cutoff).limit(50);
  for (const t of stale ?? []) {
    try { await deleteTopic(t); out.push(`süresi dolan hazır konu silindi: ${t.title}`); }
    catch (e) { out.push(`silinemedi (${t.title}): ${(e as Error).message}`); }
  }
  return out;
}

/** Zamanı gelen "Yüklenecek" hatırlatmalarını gönderir. */
export async function sendDueReminders(push: (title: string, body: string, url: string) => Promise<number>): Promise<string[]> {
  const out: string[] = [];
  const { data: due } = await db().from("topics").select("id, title, ready_at, reminded_at")
    .eq("status", "ready").eq("publish_state", "planned").lte("remind_at", new Date().toISOString()).limit(20);
  for (const t of due ?? []) {
    const left = t.ready_at ? Math.max(0, Math.round((new Date(t.ready_at).getTime() + READY_TTL_MS - Date.now()) / 3600e3)) : null;
    const sent = await push("Bugün yüklenecek video", `${t.title}${left !== null ? ` — ${left} saat içinde yüklenmezse silinecek` : ""}`, "/konular?tab=ready");
    // Ertesi sabah 10:00'da (İstanbul) bir kez daha hatırlat; sonra son hatırlatma silinmeden 3 saat önce
    const next = t.reminded_at ? null : nextMorning();
    await must(db().from("topics").update({ reminded_at: new Date().toISOString(), remind_at: next?.toISOString() ?? null }).eq("id", t.id), "hatırlatma kaydı");
    out.push(`hatırlatma (${sent} cihaz): ${t.title}`);
  }
  return out;
}

function nextMorning(now = new Date()): Date {
  const ist = new Date(now.getTime() + 3 * 3600e3);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate() + 1, 10 - 3, 0));
}

/* ───────────── v2: bağımsız shortlar ───────────── */

async function shortFiles(ids: string[]): Promise<string[]> {
  if (!ids.length) return [];
  const [{ data: shorts }, { data: jobs }] = await Promise.all([
    db().from("shorts").select("audio_path").in("id", ids),
    db().from("render_jobs").select("video_path, thumbnail_path").in("short_id", ids),
  ]);
  return [...new Set([
    ...(shorts ?? []).map((s) => s.audio_path),
    ...(jobs ?? []).flatMap((j) => [j.video_path, j.thumbnail_path]),
  ].filter((p): p is string => typeof p === "string" && p.length > 0))];
}

/** Silinen shortların başlıkları tekrar yazılmasın diye kanala kaydedilir. */
async function rememberShortTitles(rows: { channel_id: string | null; title: string }[]) {
  const byCh = new Map<string, string[]>();
  for (const r of rows) if (r.channel_id) byCh.set(r.channel_id, [...(byCh.get(r.channel_id) ?? []), r.title]);
  for (const [chId, titles] of byCh) {
    const { data: ch } = await db().from("channels").select("settings").eq("id", chId).single();
    const settings = (ch?.settings ?? {}) as Record<string, unknown>;
    const past = [...titles, ...((settings.past_short_titles as string[] | undefined) ?? [])];
    await must(db().from("channels").update({ settings: { ...settings, past_short_titles: [...new Set(past)].slice(0, 300) } })
      .eq("id", chId), "geçmiş short başlıkları");
  }
}

export async function deleteShorts(rows: { id: string; channel_id: string | null; title: string }[], remember = true) {
  if (!rows.length) return;
  await deleteFiles(await shortFiles(rows.map((r) => r.id)));
  if (remember) await rememberShortTitles(rows);
  await must(db().from("shorts").delete().in("id", rows.map((r) => r.id)), "short silme");
}

/** "Yüklendi": dosyalar silinir, kayıt kalır (başlık/kaynak tekrar kullanılmasın). */
export async function markShortUploaded(id: string) {
  await deleteFiles(await shortFiles([id]));
  await must(db().from("render_jobs").update({ video_path: null, thumbnail_path: null }).eq("short_id", id), "short yollarını temizleme");
  await must(db().from("shorts").update({ status: "uploaded", uploaded_at: new Date().toISOString(), audio_path: null })
    .eq("id", id), "short yüklendi");
}

export async function cleanupShorts(): Promise<string[]> {
  const out: string[] = [];
  // Elenen bağımsız shortlar
  const { data: rejected } = await db().from("shorts").select("id, channel_id, title")
    .eq("kind", "standalone").eq("status", "rejected").limit(200);
  if (rejected?.length) { await deleteShorts(rejected); out.push(`${rejected.length} elenen short silindi`); }
  // 2 günden uzun işaretsiz kalan hazır shortlar
  const cutoff = new Date(Date.now() - READY_TTL_MS).toISOString();
  const { data: stale } = await db().from("shorts").select("id, channel_id, title")
    .eq("kind", "standalone").eq("status", "ready").lt("ready_at", cutoff).limit(100);
  if (stale?.length) { await deleteShorts(stale); out.push(`${stale.length} süresi dolan hazır short silindi`); }
  // 30 günden eski yüklenmiş kayıtlar (başlıkları past_short_titles'ta kalır)
  const old = new Date(Date.now() - 30 * 24 * 3600e3).toISOString();
  const { data: done } = await db().from("shorts").select("id, channel_id, title")
    .eq("kind", "standalone").eq("status", "uploaded").lt("uploaded_at", old).limit(200);
  if (done?.length) await deleteShorts(done);
  return out;
}

/**
 * v3 üretimleri: Supabase Free 1 GB dolmasın diye 4 günden eski, "Yüklendi" işaretlenmemiş hazır shortların dosyaları ve kaydı silinir.
 * Drive'daki uzun videolara dokunulmaz (kullanıcının kendi Drive'ı; "Yüklendi" deyince silinir).
 */
export async function cleanupProductions(): Promise<string[]> {
  const cutoff = new Date(Date.now() - 4 * 864e5).toISOString();
  const { data: stale } = await db().from("productions").select("id, title, video_path, thumb_path")
    .eq("status", "rendered").in("kind", ["text_short", "ambient_short", "blocky_short", "quran_short"]).lt("updated_at", cutoff).limit(100);
  if (!stale?.length) return [];
  await deleteFiles(stale.flatMap((p) => [p.video_path, p.thumb_path]).filter((x): x is string => Boolean(x)));
  await must(db().from("productions").delete().in("id", stale.map((p) => p.id)), "eski üretimleri silme");
  return [`${stale.length} süresi dolan short silindi`];
}

/**
 * Bir kerelik Drive boşaltma (app_settings.drive_purge = true): uygulamanın Drive'a koyduğu tüm dosyalar kalıcı silinir
 * (drive.file kapsamı kullanıcının kendi dosyalarını göremez), o uzun videolar Kaggle'a konmak üzere yeniden üretilir.
 */
export async function purgeDrive(): Promise<string[]> {
  const { data: flag } = await db().from("app_settings").select("value").eq("key", "drive_purge").maybeSingle();
  if (flag?.value !== true) return [];
  await must(db().from("app_settings").upsert({ key: "drive_purge", value: false }), "drive_purge bayrağı");
  const { accessTokenFor } = await import("./youtube-oauth");
  const { data: accs } = await db().from("youtube_accounts").select("refresh_token");
  let deleted = 0;
  const errors: string[] = [];
  for (const rt of new Set((accs ?? []).map((a) => a.refresh_token as string))) {
    try {
      const token = await accessTokenFor(rt);
      const list = (await fetch("https://www.googleapis.com/drive/v3/files?pageSize=1000&fields=files(id)&q=trashed%3Dfalse",
        { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json())) as { files?: { id: string }[] };
      for (const f of list.files ?? []) {
        const r = await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
        if (r.ok || r.status === 404) deleted++; else errors.push(`${f.id}: ${r.status}`);
      }
    } catch (e) { errors.push((e as Error).message); }
  }
  await must(db().from("productions").update({ status: "queued", attempts: 0, error: null, drive_file_id: null, drive_link: null })
    .eq("kind", "ambient").or("drive_file_id.not.is.null,error.ilike.%storageQuotaExceeded%"), "uzun videoları yeniden sıraya alma");
  return [`Drive boşaltıldı: ${deleted} dosya silindi${errors.length ? `, hata: ${errors.join("; ").slice(0, 300)}` : ""}`];
}
