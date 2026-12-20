import { NextResponse } from "next/server";
import { oauthConfigured, redirectUri, signState, YT_SCOPES } from "@/lib/youtube-oauth";
import { fail } from "@/lib/http";

export const dynamic = "force-dynamic";

// GET /api/youtube/connect?channel_id=… → Google izin ekranı (YouTube kanalını seçersin)
export async function GET(req: Request) {
  const url = new URL(req.url);
  const channelId = url.searchParams.get("channel_id");
  if (!channelId || !/^[0-9a-f-]{36}$/.test(channelId)) return fail("channel_id gerekli");
  if (!oauthConfigured()) return fail("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET Vercel'de tanımlı değil", 409);
  const params = new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID!, redirect_uri: redirectUri(url.origin), response_type: "code",
    scope: YT_SCOPES.join(" "), access_type: "offline", prompt: "consent select_account", include_granted_scopes: "true",
    state: signState(channelId),
  });
  return NextResponse.redirect(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
}
