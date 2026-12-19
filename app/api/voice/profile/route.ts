import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { handle, readJson } from "@/lib/http";
import { enqueueVoice, getVoiceProfile } from "@/lib/voice";

export const dynamic = "force-dynamic";

// GET: ses profili + son deneme işi
export const GET = handle(async () => {
  const profile = await getVoiceProfile();
  const { data: test } = await db().from("render_jobs").select("id, status, error, created_at, updated_at")
    .eq("kind", "voice").is("script_id", null).is("short_id", null).order("created_at", { ascending: false }).limit(1).maybeSingle();
  return NextResponse.json({ ok: true, profile, test: test ?? null });
});

const Body = z.object({
  paths: z.array(z.string().startsWith("voice-samples/")).min(1).max(6),
  consent: z.literal(true), // "bu ses bana ait" onayı
});

// POST: kayıtları ses profili yap ve deneme seslendirmesi başlat
export const POST = handle(async (req) => {
  const { paths } = await readJson(req, Body);
  const value = { ref_paths: paths, created_at: new Date().toISOString() };
  const { error } = await db().from("app_settings").upsert({ key: "voice_profile", value, updated_at: new Date().toISOString() });
  if (error) throw new Error(error.message);
  const { job, kicked } = await enqueueVoice(null);
  return NextResponse.json({ ok: true, profile: value, test_job: job, kicked });
});
