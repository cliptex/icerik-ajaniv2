import "server-only";
import { db } from "./supabase";

/**
 * Modal işçisi: kuyrukta iş varsa ve çalışan işçi yoksa Modal'daki `trigger` uç noktasını çağırır.
 * Env: MODAL_TRIGGER_URL, MODAL_TRIGGER_SECRET. Bunlar tanımlıysa otomatik pilot her turda Kaggle yerine bunu çağırır.
 */
export function modalConfigured(): boolean {
  return Boolean(process.env.MODAL_TRIGGER_URL && process.env.MODAL_TRIGGER_SECRET);
}

export async function dispatchModalIfNeeded(): Promise<string | null> {
  // Vercel'de Modal ayarları varsa işçi Modal'dır (Kaggle tetiklenmez); yoksa eski Kaggle yolu sürer
  if (!modalConfigured()) return null;

  const { count } = await db().from("productions").select("id", { count: "exact", head: true })
    .eq("status", "queued").neq("kind", "ambient_short").lt("attempts", 3);
  if (!count) return null;

  // İşçi kuyruğa 30 sn'de bir bakıp nabız yazar; 2 dk içinde nabız varsa zaten çalışıyordur
  const { data: hb } = await db().from("app_settings").select("value").eq("key", "worker_heartbeat").maybeSingle();
  const at = (hb?.value as { at?: string } | null)?.at;
  if (at && Date.now() - new Date(at).getTime() < 2 * 60e3) return `Modal çalışıyor (${count} iş sırada)`;

  const workers = count >= 3 ? 2 : 1;
  const res = await fetch(process.env.MODAL_TRIGGER_URL!, {
    method: "POST", headers: { "Content-Type": "application/json" }, cache: "no-store",
    body: JSON.stringify({ secret: process.env.MODAL_TRIGGER_SECRET, workers }),
  });
  const txt = await res.text();
  await db().from("app_settings").upsert({ key: "modal_status", value: { at: new Date().toISOString(), status: res.status, body: txt.slice(0, 300), queued: count } }); // best-effort kayıt
  if (!res.ok) throw new Error(`Modal tetikleme ${res.status}: ${txt.slice(0, 200)}`);
  return `Modal başlatıldı (${workers} işçi, ${count} iş)`;
}
