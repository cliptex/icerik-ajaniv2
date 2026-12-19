import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { handle, readJson } from "@/lib/http";
import { channelLimit } from "@/lib/limits";

export const dynamic = "force-dynamic";

// Kanal hakkı: şimdilik 2; Ayarlar'dan yükseltilebilir
export const GET = handle(async () => NextResponse.json({ ok: true, ...(await channelLimit()) }));

const Body = z.object({ max_channels: z.number().int().min(1).max(20) });

export const PATCH = handle(async (req) => {
  const { max_channels } = await readJson(req, Body);
  const { used } = await channelLimit();
  if (max_channels < used) throw new Error(`Şu an ${used} kanal var; hak bunun altına indirilemez (önce kanal sil)`);
  const { error } = await db().from("app_settings")
    .upsert({ key: "max_channels", value: max_channels, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  return NextResponse.json({ ok: true, ...(await channelLimit()) });
});
