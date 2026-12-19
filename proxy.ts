import { NextRequest, NextResponse } from "next/server";

// PANEL_PASSWORD tanımlıysa tüm panel + API basic auth ile korunur.
export function proxy(req: NextRequest) {
  const pass = process.env.PANEL_PASSWORD;
  if (!pass) return NextResponse.next();

  const user = process.env.PANEL_USER || "admin";
  const header = req.headers.get("authorization") || "";
  const [scheme, encoded] = header.split(" ");
  if (scheme === "Basic" && encoded) {
    const [u, p] = atob(encoded).split(":");
    if (u === user && p === pass) return NextResponse.next();
  }
  return new NextResponse("Yetkisiz", {
    status: 401,
    headers: { "WWW-Authenticate": 'Basic realm="Icerik Ajani"' },
  });
}

// /api/cron kendi CRON_SECRET kontrolünü yapar
// sw.js, manifest ve ikon kimlik doğrulamasız: tarayıcı servis çalışanını ayrı istekle çeker
export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico|api/cron|sw.js|manifest.webmanifest|icon.svg).*)"] };
