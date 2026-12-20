import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { redirectUri, verifyState } from "@/lib/youtube-oauth";

export const dynamic = "force-dynamic";

const back = (origin: string, q: string) => NextResponse.redirect(`${origin}/settings?${q}`);

// Google buraya döner: kod → yenileme anahtarı → hangi YouTube kanalı seçildi → kaydet
export async function GET(req: Request) {
  const url = new URL(req.url);
  const err = url.searchParams.get("error");
  if (err) return back(url.origin, `yt=hata&m=${encodeURIComponent(err)}`);
  const channelId = verifyState(url.searchParams.get("state") || "");
  const code = url.searchParams.get("code");
  if (!channelId || !code) return back(url.origin, "yt=hata&m=gecersiz");

  const tok = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: process.env.GOOGLE_CLIENT_ID!, client_secret: process.env.GOOGLE_CLIENT_SECRET!,
      redirect_uri: redirectUri(url.origin), grant_type: "authorization_code" }),
  }).then((r) => r.json()) as { access_token?: string; refresh_token?: string; scope?: string; error_description?: string };
  if (!tok.access_token) return back(url.origin, `yt=hata&m=${encodeURIComponent(tok.error_description || "token")}`);
  if (!tok.refresh_token) return back(url.origin, "yt=hata&m=" + encodeURIComponent("Yenileme anahtarı gelmedi; myaccount.google.com/permissions'tan uygulama iznini kaldırıp tekrar bağla"));

  const me = await fetch("https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true", {
    headers: { Authorization: `Bearer ${tok.access_token}` },
  }).then((r) => r.json()) as { items?: { id: string; snippet: { title: string } }[] };
  const yt = me.items?.[0];
  if (!yt) return back(url.origin, "yt=hata&m=" + encodeURIComponent("Bu Google hesabında YouTube kanalı yok"));

  const { error } = await db().from("youtube_accounts").upsert({
    channel_id: channelId, youtube_channel_id: yt.id, youtube_title: yt.snippet.title,
    refresh_token: tok.refresh_token, scopes: tok.scope ?? null, updated_at: new Date().toISOString(),
  });
  if (error) return back(url.origin, `yt=hata&m=${encodeURIComponent(error.message)}`);
  return back(url.origin, `yt=ok&k=${encodeURIComponent(yt.snippet.title)}`);
}
