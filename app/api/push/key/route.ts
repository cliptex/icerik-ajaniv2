import { NextResponse } from "next/server";
import { pushConfigured } from "@/lib/push";

export const dynamic = "force-dynamic";

// Paneldeki "Bildirimleri aç" düğmesi için açık anahtar (gizli değil)
export async function GET() {
  return NextResponse.json({ ok: true, configured: pushConfigured(), key: process.env.VAPID_PUBLIC_KEY ?? null });
}
