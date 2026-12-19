import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";
import { pushAll } from "@/lib/push";

export const dynamic = "force-dynamic";

const Sub = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }),
});

// POST: bu cihazı bildirimlere abone et (ve deneme bildirimi gönder)
export async function POST(req: Request) {
  const parsed = Sub.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return fail("Geçersiz abonelik");
  const { error } = await db().from("push_subscriptions").upsert({
    endpoint: parsed.data.endpoint, keys: parsed.data.keys, user_agent: req.headers.get("user-agent")?.slice(0, 200) ?? null,
  });
  if (error) return fail(error.message, 500);
  const sent = await pushAll("Bildirimler açık", "Yüklenecek videolar için burada hatırlatma alacaksın.", "/");
  return NextResponse.json({ ok: true, sent });
}
