import { NextResponse } from "next/server";
import { db } from "@/lib/supabase";
import { getState } from "@/lib/autopilot";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

/** Panelin "Ajanlar" bölümü: her ajanın şu an ne yaptığı ve en son ne zaman ne yaptığı. */
const AGENTS = [
  { key: "research", name: "Araştırmacı", icon: "🔎", job: "Kanal için güncel konu adayları bulur", match: /araştırıl/i },
  { key: "editor", name: "Editör", icon: "🧭", job: "Adaylardan günün konusunu seçer", match: /editör/i },
  { key: "verify", name: "Doğrulayıcı", icon: "✅", job: "İddiaları kaynaklarla kontrol eder", match: /doğrulan/i },
  { key: "script", name: "Senarist", icon: "✍️", job: "Uzun video senaryosunu yazar", match: /senaryo/i },
  { key: "shorts", name: "Short yazarı", icon: "📱", job: "Dikey short metnini çıkarır", match: /shorts yaz/i },
  { key: "seo", name: "SEO", icon: "🏷️", job: "Başlık, açıklama, etiket ve kapak yazısı", match: /seo/i },
  { key: "risk", name: "Risk", icon: "🛡️", job: "Telif, yanıltma ve politika riski", match: /risk/i },
  { key: "visuals", name: "Görsel yönetmen", icon: "🎞️", job: "Sahne planı ve gerçek fotoğraf isimleri", match: /görsel plan/i },
  { key: "pronounce", name: "Okunuş", icon: "🗣️", job: "Yabancı isim ve kısaltmaların okunuşu", match: /okunuş/i },
  { key: "trend", name: "Trend analisti", icon: "📈", job: "YouTube'da en çok izlenenleri analiz eder", match: /trend/i },
  { key: "short_series", name: "Seri yazarı", icon: "🎬", job: "Günlük bağımsız shortları yazar", match: /short yazılıyor|short serisi/i },
  { key: "short_check", name: "Short denetçisi", icon: "🔍", job: "Hadis, ayet ve bilgileri kaynakla doğrular", match: /short doğrulan/i },
] as const;

const ago = (iso: string | null | undefined) => (iso ? Math.round((Date.now() - new Date(iso).getTime()) / 60000) : null);

export const GET = handle(async () => {
  const [state, runsRes, jobsRes, settingsRes] = await Promise.all([
    getState(),
    db().from("agent_runs").select("agent, topic_id, ok, error, duration_ms, created_at")
      .gte("created_at", new Date(Date.now() - 3 * 86400e3).toISOString()).order("created_at", { ascending: false }).limit(400),
    db().from("render_jobs").select("id, kind, status, updated_at, script_id, short_id, error")
      .or(`status.eq.rendering,status.eq.queued,and(status.eq.done,updated_at.gte.${new Date(Date.now() - 86400e3).toISOString()})`)
      .order("updated_at", { ascending: false }).limit(200),
    db().from("app_settings").select("key, value").in("key", ["tts_progress", "kaggle_status", "kaggle_status_2", "kaggle_run", "kaggle_run_2"]),
  ]);
  const runs = runsRes.data ?? [];
  const jobs = jobsRes.data ?? [];
  const settings = Object.fromEntries((settingsRes.data ?? []).map((r) => [r.key, r.value as Record<string, unknown>]));

  // Konu başlıkları (son çalışmalar + işlenen render'lar için)
  const topicIds = new Set(runs.slice(0, 120).map((r) => r.topic_id).filter(Boolean) as string[]);
  const scriptIds = new Set(jobs.map((j) => j.script_id).filter(Boolean) as string[]);
  const shortIds = jobs.map((j) => j.short_id).filter(Boolean) as string[];
  const { data: shorts } = shortIds.length ? await db().from("shorts").select("id, script_id, title").in("id", shortIds) : { data: [] };
  for (const s of shorts ?? []) if (s.script_id) scriptIds.add(s.script_id);
  const { data: scripts } = scriptIds.size ? await db().from("scripts").select("id, topic_id").in("id", [...scriptIds]) : { data: [] };
  for (const s of scripts ?? []) topicIds.add(s.topic_id);
  const { data: topics } = topicIds.size ? await db().from("topics").select("id, title").in("id", [...topicIds]) : { data: [] };
  const title = (id?: string | null) => (topics ?? []).find((t) => t.id === id)?.title ?? null;
  const scriptTopic = (sid?: string | null) => (scripts ?? []).find((s) => s.id === sid)?.topic_id ?? null;
  // Bağımsız short'un konusu yok: başlığı gösterilir
  const jobTopic = (j: { script_id: string | null; short_id: string | null }) => {
    const sh = (shorts ?? []).find((s) => s.id === j.short_id);
    return title(scriptTopic(j.script_id ?? sh?.script_id)) ?? sh?.title ?? null;
  };

  const current = state.current ?? "";
  const agents = AGENTS.map((a) => {
    const mine = runs.filter((r) => r.agent === a.key);
    const last = mine[0];
    const today = mine.filter((r) => ago(r.created_at)! < 24 * 60);
    return {
      key: a.key, name: a.name, icon: a.icon, job: a.job,
      working: state.running && a.match.test(current) ? current.replace(/^\[[^\]]*\]\s*/, "") : null,
      last: last ? { min: ago(last.created_at), ok: last.ok, topic: title(last.topic_id), error: last.error?.slice(0, 160) ?? null } : null,
      today: today.length, errors: today.filter((r) => !r.ok).length,
    };
  });

  // Kaggle işçileri: seslendirme ve video render
  const rendering = jobs.filter((j) => j.status === "rendering");
  const queued = jobs.filter((j) => j.status === "queued");
  const tts = settings.tts_progress as { at?: string; line?: string } | undefined;
  const workers = [1, 2].map((n) => {
    const st = settings[n === 1 ? "kaggle_status" : "kaggle_status_2"] as { status?: string; raw?: { status?: string }; at?: string } | undefined;
    return { n, status: st?.raw?.status ?? st?.status ?? "—", checked_min: ago(st?.at) };
  });
  const media = {
    workers,
    rendering: rendering.map((j) => ({ kind: j.kind, topic: jobTopic(j), min: ago(j.updated_at) })),
    queued: { voice: queued.filter((j) => j.kind === "voice").length, long: queued.filter((j) => j.kind === "long").length, short: queued.filter((j) => j.kind === "short").length },
    done24h: { long: jobs.filter((j) => j.status === "done" && j.kind === "long").length, short: jobs.filter((j) => j.status === "done" && j.kind === "short").length },
    tts: tts?.line ? { line: tts.line, min: ago(tts.at) } : null,
  };

  return NextResponse.json({ ok: true, running: state.running, current: state.current, agents, media });
});
