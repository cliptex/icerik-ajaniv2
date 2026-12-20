import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";

export const dynamic = "force-dynamic";

// DELETE: kanalın YouTube bağlantısını kaldırır (Google tarafındaki izin myaccount.google.com/permissions'tan da silinebilir)
export async function DELETE(_req: Request, { params }: { params: Promise<{ channelId: string }> }) {
  const { channelId } = await params;
  const { error } = await db().from("youtube_accounts").delete().eq("channel_id", channelId);
  if (error) return fail(error.message, 500);
  return NextResponse.json({ ok: true });
}
