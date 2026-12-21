import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { redirectUri, verifyState } from "@/lib/youtube-oauth";

export const dynamic = "force-dynamic";

const back = (origin: string, q: string) => NextResponse.redirect(`${origin}/settings?${q}`);

// Google buraya döner: kod → yenileme anahtarı → hangi hesap → kaydet (videolar bu hesabın Drive'ına gider)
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

  // İzin ekranında Drive kutusu işaretlenmezse token gelir ama dosya yüklenemez: hemen söyle
  if (!tok.scope?.includes("drive.file")) return back(url.origin, "yt=hata&m=" + encodeURIComponent("Drive izni verilmedi. Tekrar bağla ve izin ekranındaki Drive kutusunu işaretle"));

  const me = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
    headers: { Authorization: `Bearer ${tok.access_token}` },
  }).then((r) => r.json()) as { sub?: string; email?: string };
  if (!me.sub) return back(url.origin, "yt=hata&m=" + encodeURIComponent("Google hesabı okunamadı"));

  const { error } = await db().from("youtube_accounts").upsert({
    channel_id: channelId, youtube_channel_id: me.sub, youtube_title: me.email ?? "Google hesabı",
    refresh_token: tok.refresh_token, scopes: tok.scope ?? null, updated_at: new Date().toISOString(),
  });
  if (error) return back(url.origin, `yt=hata&m=${encodeURIComponent(error.message)}`);
  return back(url.origin, `yt=ok&k=${encodeURIComponent(me.email ?? "")}`);
}
