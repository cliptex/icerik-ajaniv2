/**
 * Tarayıcı bildirimleri (Web Push). Panel "Bildirimleri aç" ile abone olur;
 * "Yüklenecek" hatırlatmaları buradan gider. Anahtarlar: VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY (Vercel env).
 */
import * as webpush from "web-push";
import { db } from "./supabase";

export const pushConfigured = () => !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);

let ready = false;
function init() {
  if (ready) return;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || "mailto:bildirim@icerik-ajaniv2.local",
    process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
  ready = true;
}

/** Tüm abone cihazlara gönderir; gönderilen cihaz sayısını döner. Süresi dolmuş abonelikler silinir. */
export async function pushAll(title: string, body: string, url = "/"): Promise<number> {
  if (!pushConfigured()) return 0;
  init();
  const { data: subs } = await db().from("push_subscriptions").select("endpoint, keys");
  let sent = 0;
  for (const s of subs ?? []) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: s.keys as { p256dh: string; auth: string } },
        JSON.stringify({ title, body, url }), { TTL: 6 * 3600 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) await db().from("push_subscriptions").delete().eq("endpoint", s.endpoint);
    }
  }
  return sent;
}
