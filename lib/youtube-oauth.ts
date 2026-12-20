import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Google Drive bağlama (OAuth 2.0, çevrimdışı erişim). Env: GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET.
 * YouTube'a otomatik yükleme yok: hazır videolar kanalın Drive klasörüne konur, kullanıcı elle yükler.
 * Yenileme anahtarı youtube_accounts tablosuna yazılır (tarihsel ad), yalnızca sunucu ve işçi okur.
 */
export const YT_SCOPES = [
  "openid", "email",
  "https://www.googleapis.com/auth/drive.file",   // yalnızca uygulamanın kendi koyduğu dosyalar (hassas olmayan kapsam)
];

export function oauthConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

const secret = () => process.env.CRON_SECRET || process.env.PANEL_PASSWORD || process.env.SUPABASE_SERVICE_ROLE_KEY || "";

/** state = kanalId.zaman.imza — sahte geri dönüşleri reddetmek için */
export function signState(channelId: string): string {
  const ts = Date.now().toString(36);
  const sig = createHmac("sha256", secret()).update(`${channelId}.${ts}`).digest("base64url").slice(0, 32);
  return `${channelId}.${ts}.${sig}`;
}

export function verifyState(state: string): string | null {
  const [id, ts, sig] = state.split(".");
  if (!id || !ts || !sig) return null;
  if (Date.now() - parseInt(ts, 36) > 30 * 60e3) return null;     // 30 dk geçerli
  const want = createHmac("sha256", secret()).update(`${id}.${ts}`).digest("base64url").slice(0, 32);
  const a = Buffer.from(sig), b = Buffer.from(want);
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}

export const redirectUri = (origin: string) => `${origin}/api/youtube/callback`;

export async function accessTokenFor(refreshToken: string): Promise<string> {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      refresh_token: refreshToken, grant_type: "refresh_token" }),
  });
  const j = (await r.json()) as { access_token?: string; error?: string };
  if (!j.access_token) throw new Error(`Google token yenilenemedi: ${j.error ?? r.status}`);
  return j.access_token;
}

/** Uygulamanın Drive'a koyduğu dosyayı siler (yüklendi işaretlenince yer açılsın) */
export async function driveDelete(refreshToken: string, fileId: string): Promise<void> {
  const token = await accessTokenFor(refreshToken);
  const r = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
  if (!r.ok && r.status !== 404) throw new Error(`Drive dosyası silinemedi (${r.status})`);
}
