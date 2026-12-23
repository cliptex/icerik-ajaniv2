import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { getVoiceProfile } from "@/lib/voice";

export const dynamic = "force-dynamic";

// Kurulum durumu (değerleri değil, varlığını döner)
export async function GET() {
  const env = (k: string) => Boolean(process.env[k]);
  const [{ data: ks }, profile] = await Promise.all([
    db().from("app_settings").select("key, value").in("key", ["kaggle_status", "kaggle_status_2"]),
    getVoiceProfile(),
  ]);
  type KStatus = { at?: string; raw?: { status?: string } };
  const kaggle = (ks ?? []).map((r) => {
    const v = (r.value ?? {}) as KStatus;
    return { key: r.key, status: v.raw?.status ?? null, at: v.at ?? null };
  });
  return NextResponse.json({
    ok: true,
    env: {
      gemini: env("GEMINI_API_KEY"),
      groq: env("GROQ_API_KEY"),
      anthropic: env("ANTHROPIC_API_KEY"),
      tavily: env("TAVILY_API_KEY"),
      youtube_data: env("YOUTUBE_API_KEY"),
      tmdb: env("TMDB_API_KEY"),
      kaggle: env("KAGGLE_USERNAME") && (env("KAGGLE_API_TOKEN") || env("KAGGLE_KEY")),
      pixabay: env("PIXABAY_API_KEY") || env("PEXELS_API_KEY"),
      push: env("VAPID_PUBLIC_KEY") && env("VAPID_PRIVATE_KEY"),
      google_oauth: env("GOOGLE_CLIENT_ID") && env("GOOGLE_CLIENT_SECRET"),
      freesound: env("FREESOUND_API_KEY"),
      modal: env("MODAL_TRIGGER_URL") && env("MODAL_TRIGGER_SECRET"),
    },
    voice_profile: Boolean(profile),
    kaggle,
  });
}
