import "server-only";
import { z } from "zod";
import { db } from "./supabase";
import { runAgent } from "./agent";
import { getChannel } from "./http";
import { briefInsights, latestTrend } from "./trends";
import type { Channel } from "./types";
import { chapterInfo, fetchVerses, RECITERS } from "./quran";
import { occasionsFor } from "./occasions";

/**
 * v3 sessiz kanallar (settings.format):
 *   "ambient"     — uzun ambiyans videoları (saatlerce, seslendirme yok) + her birinden 2 dikey short
 *   "text_shorts" — yazılı shortlar (satırlar sırayla belirir, yumuşak müzik/doğa yatağı)
 *   "blocky"      — 3B blok karakter animasyon shortları (Bloop + Capy; "1 sn vs 1 sa", "2000 vs 2050")
 * Plan ajanı yazar; worker (Kaggle) sesi kodla üretir, kurgular ve doğrudan YouTube'a yükler.
 */

export type ProductionFormat = "ambient" | "text_shorts" | "blocky" | "quran";

export const formatOf = (c: Channel): ProductionFormat | null => {
  const f = (c.settings as Record<string, unknown>)?.format;
  return f === "ambient" || f === "text_shorts" || f === "blocky" || f === "quran" ? f : null;
};

const st = (c: Channel) => (c.settings ?? {}) as Record<string, unknown>;

/**
 * Önerilen yayın saatleri (UTC; Türkiye = UTC+3). Hedef: ABD öğleden sonrası (14-16 ET) + Avrupa akşamı.
 *  - Uzun ambiyans: 22:00 UTC (TR 01:00, ABD doğu 17:00) → ABD akşamı ve uyku saatinden önce önerilere girsin
 *  - Ambiyans short: 18:00 / 20:00 UTC (TR 21:00 / 23:00)
 *  - Yazılı short: 18:00 / 20:00 UTC (TR 21:00 / 23:00) — Avrupa akşamı + ABD öğlen-öğleden sonra
 *  - Blok (çocuk/genç) short: 20:30 / 21:30 UTC (TR 23:30 / 00:30) — ABD okul çıkışı
 */
const AMBIENT_HOUR = 22;
const AMBIENT_SHORT_HOURS = [18, 20, 19];
const TEXT_SHORT_HOURS = [18, 20, 19, 21];
const BLOCKY_SHORT_HOURS = [20, 21, 22, 19];

const at = (ymd: string, hour: number) => {
  const d = new Date(`${ymd}T00:00:00Z`);
  if (hour < 6) d.setUTCDate(d.getUTCDate() + 1);    // gece yarısını geçen saatler ertesi güne
  d.setUTCHours(hour, hour === 20 || hour === 21 ? 30 : 0, 0, 0);
  return d.toISOString();
};

/** Mevsimsel kancalar (ABD/Avrupa takvimi) */
function seasonal(ymd: string): string[] {
  const d = new Date(`${ymd}T12:00:00Z`);
  const m = d.getUTCMonth() + 1, day = d.getUTCDate();
  const out: string[] = [];
  if (m === 12 && day >= 1) out.push("Christmas season / holiday cozy");
  if (m === 12 || m <= 2) out.push("winter: snow, cold nights, fireplace");
  if (m >= 3 && m <= 5) out.push("spring: gentle rain, birds, blossoms");
  if (m >= 6 && m <= 8) out.push("summer: night crickets, ocean, thunderstorms");
  if (m >= 9 && m <= 11) out.push("autumn: falling leaves, rainy forest, cabins");
  if (m === 10 && day >= 20) out.push("Halloween week: spooky-cozy storm");
  if (m === 11 && day >= 20 && day <= 30) out.push("Thanksgiving week");
  if (m === 1 && day <= 7) out.push("New Year fresh start");
  return out;
}

const Layer = z.object({
  type: z.string(), level: z.coerce.number().min(0).max(1).default(0.6),
  intensity: z.string().optional(), every: z.coerce.number().optional(), key: z.string().optional(), mood: z.string().optional(),
  query: z.string().optional(), fallback: z.string().optional(),
}).passthrough();
const Seo = z.object({ title: z.string().min(3), description: z.string().default(""), tags: z.array(z.string()).default([]) });

const AmbientOut = z.object({
  videos: z.array(z.object({
    scene: z.string(), hours: z.coerce.number(), grade: z.string().default("calm"),
    visual_queries: z.array(z.string()).min(1), audio: z.object({ layers: z.array(Layer).min(1) }),
    thumb_text: z.string().default(""), seo: Seo,
    shorts: z.array(z.object({ caption: z.string().default(""), seconds: z.coerce.number().default(20), title: z.string(),
      description: z.string().default(""), tags: z.array(z.string()).default([]) })).default([]),
  })).min(1),
});

async function recentTitles(channelId: string, kind: string, limit = 60): Promise<string[]> {
  const { data } = await db().from("productions").select("title").eq("channel_id", channelId).eq("kind", kind)
    .order("created_at", { ascending: false }).limit(limit);
  return (data ?? []).map((r) => r.title);
}

/** Uzun ambiyans videolarını planlar ve kuyruğa koyar (her biri için 2 türev short kaydı). */
export async function stepAmbientPlan(channelId: string, forDate: string, count: number) {
  const channel = await getChannel(channelId);
  const s = st(channel);
  const pattern = (Array.isArray(s.hours_pattern) ? s.hours_pattern : [3, 2, 3, 4, 2, 3]) as number[];
  const { count: made } = await db().from("productions").select("id", { count: "exact", head: true })
    .eq("channel_id", channelId).eq("kind", "ambient");
  const slots = Array.from({ length: count }, (_, i) => pattern[((made ?? 0) + i) % pattern.length]);

  const { data, usage } = await runAgent({
    agent: "ambient", channel,
    input: {
      for_date: forDate, count, slots, occasions: seasonal(forDate),
      trend_insights: briefInsights((await latestTrend(channelId, "long"))?.insights),
      recent_titles: await recentTitles(channelId, "ambient"),
      freesound: Boolean(process.env.FREESOUND_API_KEY),
    },
    schema: AmbientOut, maxTokens: 6000, searchRecency: null,
  });

  const created = [];
  for (const [i, v] of data.videos.slice(0, count).entries()) {
    const hours = slots[i] ?? v.hours;
    const { data: parent, error } = await db().from("productions").insert({
      channel_id: channelId, kind: "ambient", status: "queued", for_date: forDate, title: v.seo.title.slice(0, 100),
      publish_at: at(forDate, AMBIENT_HOUR),
      plan: { scene: v.scene, hours, grade: v.grade, visual_queries: v.visual_queries.slice(0, 4), audio: v.audio,
        thumb_text: v.thumb_text, seed: Math.floor(Math.random() * 1e9), shorts: v.shorts.slice(0, 3) },
      seo: { ...v.seo, tags: v.seo.tags.slice(0, 25) },
    }).select().single();
    if (error) throw new Error(error.message);
    created.push(parent);
    const nKids = Math.max(0, Math.min(Number(s.shorts_per_long ?? 2), 3));
    const kids = v.shorts.slice(0, nKids).map((sh, k) => ({
      channel_id: channelId, parent_id: parent.id, kind: "ambient_short", status: "queued", for_date: forDate,
      title: sh.title.slice(0, 100), publish_at: at(forDate, AMBIENT_SHORT_HOURS[k % AMBIENT_SHORT_HOURS.length]),
      plan: { caption: sh.caption, seconds: sh.seconds }, seo: { title: sh.title, description: sh.description, tags: sh.tags.slice(0, 10) },
    }));
    if (kids.length) {
      const { error: kErr } = await db().from("productions").insert(kids);
      if (kErr) throw new Error(kErr.message);
    }
  }
  return { created, usage };
}

const TextOut = z.object({
  shorts: z.array(z.object({
    series: z.string().default("general"), lines: z.array(z.string().min(1)).min(2).max(7),
    source: z.string().nullable().optional(), bg_queries: z.array(z.string()).default([]),
    audio: z.object({ layers: z.array(Layer).min(1) }).default({ layers: [{ type: "pad", level: 0.6 }] }),
    seo: Seo,
  })).min(1),
});

/** Ağırlıklı, dönüşümlü seri planı (son kullanımlara göre) */
function planSeries(series: { key: string; weight?: number }[], used: Record<string, number>, n: number): string[] {
  if (!series.length) return Array(n).fill("general");
  const u = { ...used }, out: string[] = [];
  for (let i = 0; i < n; i++) {
    const pick = [...series].sort((a, b) => (u[a.key] ?? 0) / (a.weight ?? 1) - (u[b.key] ?? 0) / (b.weight ?? 1))[0];
    out.push(pick.key); u[pick.key] = (u[pick.key] ?? 0) + 1;
  }
  return out;
}

/** Yazılı shortları yazar ve kuyruğa koyar; yayın saatleri ABD/Avrupa gün içine yayılır. */
export async function stepTextShorts(channelId: string, forDate: string, count: number) {
  const channel = await getChannel(channelId);
  const s = st(channel);
  const series = (Array.isArray(s.short_series) ? s.short_series : []) as { key: string; label: string; brief?: string; weight?: number }[];
  const { data: recent } = await db().from("productions").select("title, plan").eq("channel_id", channelId).eq("kind", "text_short")
    .order("created_at", { ascending: false }).limit(150);
  const used: Record<string, number> = {};
  for (const r of (recent ?? []).slice(0, 40)) {
    const k = (r.plan as { series?: string })?.series;
    if (k) used[k] = (used[k] ?? 0) + 1;
  }
  const { count: already } = await db().from("productions").select("id", { count: "exact", head: true })
    .eq("channel_id", channelId).eq("kind", "text_short").eq("for_date", forDate);

  const { data, usage } = await runAgent({
    agent: "text_shorts", channel,
    input: {
      for_date: forDate, count, plan: planSeries(series, used, count), series,
      trend_insights: briefInsights((await latestTrend(channelId, "short"))?.insights),
      recent: (recent ?? []).map((r) => ({ title: r.title, lines: (r.plan as { lines?: string[] })?.lines })).slice(0, 80),
    },
    schema: TextOut, maxTokens: 6000, searchRecency: null,
  });

  const rows = data.shorts.slice(0, count).map((x, i) => {
    const lines = x.lines.map((l) => l.trim()).filter(Boolean);
    if (x.source && !lines.some((l) => l.startsWith("—"))) lines.push(`— ${x.source}`);
    return {
      channel_id: channelId, kind: "text_short", status: "queued", for_date: forDate,
      title: x.seo.title.slice(0, 100),
      publish_at: at(forDate, TEXT_SHORT_HOURS[((already ?? 0) + i) % TEXT_SHORT_HOURS.length]),
      plan: { series: x.series, lines, source: x.source ?? null, bg_queries: x.bg_queries.slice(0, 3), audio: x.audio,
        seed: Math.floor(Math.random() * 1e9) },
      seo: { ...x.seo, tags: x.seo.tags.slice(0, 12) },
    };
  });
  const { data: inserted, error } = await db().from("productions").insert(rows).select();
  if (error) throw new Error(error.message);
  return { created: inserted ?? [], usage };
}

/** Kanalın YouTube bağlantısı var mı */
export async function hasYoutube(channelId: string): Promise<boolean> {
  const { count } = await db().from("youtube_accounts").select("channel_id", { count: "exact", head: true }).eq("channel_id", channelId);
  return (count ?? 0) > 0;
}

const BLOCKY_SUBJECTS = ["ice_cream", "cake", "house", "snowman", "burger", "pizza", "christmas_tree", "car", "sandcastle", "tower"] as const;
const BlockyOut = z.object({
  shorts: z.array(z.object({
    format: z.enum(["time_levels", "eras", "attempts"]).catch("time_levels"),
    subject: z.enum(BLOCKY_SUBJECTS).catch("tower"),
    labels: z.array(z.string().min(1).max(16)).min(2).max(4),
    palette: z.enum(["sunny", "candy", "night", "desert", "snow"]).catch("sunny"),
    theme: z.enum(["cooking", "building", "water"]).catch("building"),
    hook: z.string().max(40).default(""),
    seo: Seo,
  })).min(1),
});

/** 3B blok shortları planlar; işçi Blender ile çizer, kodla ses üretir. */
export async function stepBlockyShorts(channelId: string, forDate: string, count: number) {
  const channel = await getChannel(channelId);
  const { data: recent } = await db().from("productions").select("title, plan").eq("channel_id", channelId).eq("kind", "blocky_short")
    .order("created_at", { ascending: false }).limit(40);
  const { count: already } = await db().from("productions").select("id", { count: "exact", head: true })
    .eq("channel_id", channelId).eq("kind", "blocky_short").eq("for_date", forDate);
  const { data, usage } = await runAgent({
    agent: "blocky_shorts", channel,
    input: {
      for_date: forDate, count, occasions: seasonal(forDate),
      trend_insights: briefInsights((await latestTrend(channelId, "short"))?.insights),
      recent: (recent ?? []).map((r) => ({ title: r.title, format: (r.plan as { format?: string })?.format, subject: (r.plan as { subject?: string })?.subject })),
    },
    schema: BlockyOut, maxTokens: 4000, searchRecency: null,
  });
  const rows = data.shorts.slice(0, count).map((x, i) => ({
    channel_id: channelId, kind: "blocky_short", status: "queued", for_date: forDate,
    title: x.seo.title.slice(0, 100),
    publish_at: at(forDate, BLOCKY_SHORT_HOURS[((already ?? 0) + i) % BLOCKY_SHORT_HOURS.length]),
    plan: { format: x.format, subject: x.subject, scores: x.format === "attempts" ? ["2/10", "6/10", "11/10"] : undefined, labels: x.labels.slice(0, 3), palette: x.palette, theme: x.theme, hook: x.hook,
      seed: Math.floor(Math.random() * 1e9) },
    seo: { ...x.seo, tags: x.seo.tags.slice(0, 12) },
  }));
  const { data: inserted, error } = await db().from("productions").insert(rows).select();
  if (error) throw new Error(error.message);
  return { created: inserted ?? [], usage };
}

const QuranOut = z.object({
  shorts: z.array(z.object({
    surah: z.number().int().min(1).max(114),
    from: z.number().int().min(1),
    to: z.number().int().min(1),
    theme: z.string().max(80),
    seo: Seo,
  })).min(1),
});
const QURAN_SHORT_HOURS = [16, 18, 19, 17];   // TR 19:00 / 21:00 / 22:00 / 20:00 (akşam namazı sonrası)
const MAX_QURAN_CHARS = 420;                  // ~60-90 sn tilavet

/** Kuran shortları: ajan ayet aralığı seçer; metin + meal api.quran.com'dan çekilir (yapay zekâ yazmaz). */
export async function stepQuranShorts(channelId: string, forDate: string, count: number) {
  const channel = await getChannel(channelId);
  const { data: recent } = await db().from("productions").select("plan").eq("channel_id", channelId).eq("kind", "quran_short")
    .order("created_at", { ascending: false }).limit(60);
  const used = (recent ?? []).map((r) => (r.plan as { ref?: string })?.ref).filter(Boolean);
  const { count: already } = await db().from("productions").select("id", { count: "exact", head: true })
    .eq("channel_id", channelId).eq("kind", "quran_short").eq("for_date", forDate);
  const occ = occasionsFor(forDate).map((o) => `${o.label}: ${o.note}`);
  const { data, usage } = await runAgent({
    agent: "quran_shorts", channel,
    input: { for_date: forDate, count, occasions: occ, recently_used: used, weekday: new Date(`${forDate}T09:00:00Z`).getUTCDay() },
    schema: QuranOut, maxTokens: 3000, searchRecency: null,
  });
  const rows = [];
  for (const [i, x] of data.shorts.slice(0, count).entries()) {
    try {
      const ch = await chapterInfo(x.surah);
      const from = Math.min(x.from, ch.count);
      let to = Math.min(Math.max(x.to, from), ch.count, from + 5);
      let verses = await fetchVerses(x.surah, from, to);
      // çok uzunsa sondan kısalt (tek ayet kalabilir)
      while (verses.length > 1 && verses.reduce((n, v) => n + v.ar.length, 0) > MAX_QURAN_CHARS) { verses = verses.slice(0, -1); to--; }
      const ref = `${x.surah}:${from}-${to}`;
      if (used.includes(ref)) continue;
      const reciter = RECITERS[((already ?? 0) + i + used.length) % RECITERS.length];
      rows.push({
        channel_id: channelId, kind: "quran_short", status: "queued", for_date: forDate,
        title: x.seo.title.slice(0, 100),
        publish_at: at(forDate, QURAN_SHORT_HOURS[((already ?? 0) + i) % QURAN_SHORT_HOURS.length]),
        plan: { ref, surah: x.surah, from, to, surah_name: ch.name, surah_ar: ch.ar, theme: x.theme, verses,
          reciter: reciter.folder, reciter_name: reciter.name, seed: Math.floor(Math.random() * 1e9) },
        seo: { ...x.seo, description: `${x.seo.description}\n\n${ch.name} Suresi ${from}${to > from ? `-${to}` : ""}. ayet · Okuyan: ${reciter.name} · Meal: Diyanet İşleri Başkanlığı`, tags: x.seo.tags.slice(0, 12) },
      });
    } catch (e) {
      console.error("Kuran shortu atlandı:", (e as Error).message);   // bilinçli: bir ayet aralığı gelmezse diğerleri devam etsin
    }
  }
  if (!rows.length) throw new Error("Kuran shortu üretilemedi (ayet aralıkları geçersiz ya da tekrar)");
  const { data: inserted, error } = await db().from("productions").insert(rows).select();
  if (error) throw new Error(error.message);
  return { created: inserted ?? [], usage };
}
