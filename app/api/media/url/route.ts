import { NextResponse } from "next/server";
import { handle, HttpError } from "@/lib/http";
import { signedDownload } from "@/lib/storage";

export const dynamic = "force-dynamic";

// GET /api/media/url?path=...&download=dosya.mp4
export const GET = handle(async (req) => {
  const u = new URL(req.url);
  const path = u.searchParams.get("path");
  if (!path) throw new HttpError("path gerekli");
  const url = await signedDownload(path, 3600, u.searchParams.get("download") || undefined);
  return NextResponse.json({ ok: true, url });
});
