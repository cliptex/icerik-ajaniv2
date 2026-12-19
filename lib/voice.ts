import "server-only";
import { db } from "./supabase";
import { kickWorker } from "./worker";

export interface VoiceProfile {
  ref_paths: string[];
  created_at: string;
  test_path?: string;
  tested_at?: string;
}

export async function getVoiceProfile(): Promise<VoiceProfile | null> {
  const { data } = await db().from("app_settings").select("value").eq("key", "voice_profile").maybeSingle();
  const v = data?.value as VoiceProfile | undefined;
  return v?.ref_paths?.length ? v : null;
}

/** Senaryonun (ve shorts'larının) eksik seslerini kendi sesinden klonla üretmek için iş ekler. Zaten bekleyen varsa onu döner. */
export async function enqueueVoice(scriptId: string | null) {
  let q = db().from("render_jobs").select("*").eq("kind", "voice").in("status", ["queued", "rendering"]);
  q = scriptId ? q.eq("script_id", scriptId) : q.is("script_id", null).is("short_id", null); // ses testi: short seslendirmesi değil
  const { data: existing } = await q.limit(1).maybeSingle();
  if (existing) return { job: existing, kicked: false };
  const { data: job, error } = await db()
    .from("render_jobs").insert({ kind: "voice", script_id: scriptId }).select().single();
  if (error) throw new Error(error.message);
  return { job, kicked: await kickWorker() };
}
