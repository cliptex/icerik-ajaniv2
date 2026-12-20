import "server-only";
import { lintSeo } from "./youtube-rules";
import { addDays, istanbulToday, occasionsFor, trDayMonth, upcomingOccasions } from "./occasions";
import { topVideos, youtubeDataConfigured } from "./youtube-data";
import { z } from "zod";
import { runAgent } from "./agent";
import { db, must } from "./supabase";
import { getChannel, getScript, getShort, getTopic, HttpError } from "./http";
import type { Channel, Claim, Short, VoiceTake } from "./types";
import { briefInsights, latestTrend } from "./trends";

/* Her ajan adımı burada: hem panel butonları (route'lar) hem otomatik pilot bunları çağırır. */

const Src = z.object({ title: z.string().optional(), url: z.string().url() });

/* ───────────── verify ───────────── */

const VerifyOut = z.object({
  topic_ok: z.boolean(),
  notes: z.string().optional().default(""),
  claims: z
    .array(
      z.object({
        claim: z.string().min(3),
        verdict: z.enum(["verified", "disputed", "false", "unverifiable"]),
        confidence: z.coerce.number().min(0).max(1).optional(),
        evidence: z.string().optional().default(""),
        sources: z.array(Src).default([]),
      })
    )
    .min(1),
});

/**
 * candidate: uzun video adayı (elle mod) — konu "pending" kalır. Geçerse checked_at dolar, geçmezse doğrudan elenir.
 */
export async function stepVerify(topicId: string, opts: { candidate?: boolean } = {}) {
  const topic = await getTopic(topicId);
  const allowed = opts.candidate ? ["pending"] : ["approved", "verified"];
  if (!allowed.includes(topic.status)) {
    throw new HttpError(`Doğrulama için konu ${opts.candidate ? "aday" : "onaylı"} olmalı (şu an: ${topic.status})`, 409);
  }
  const channel = await getChannel(topic.channel_id);
  const { data, usage } = await runAgent({
    agent: "verify",
    channel,
    topicId: topic.id,
    input: { title: topic.title, angle: topic.angle, summary: topic.summary, why_now: topic.why_now, sources: topic.sources },
    schema: VerifyOut,
    maxTokens: 8000,
  });

  await must(db().from("claims").delete().eq("topic_id", topic.id), "eski iddiaları silme");
  const { data: claims, error } = await db()
    .from("claims")
    .insert(
      data.claims.map((c) => ({
        topic_id: topic.id, claim: c.claim, verdict: c.verdict,
        confidence: c.confidence ?? null, evidence: c.evidence, sources: c.sources,
      }))
    )
    .select();
  if (error) throw new Error(error.message);

  const verifiedCount = data.claims.filter((c) => c.verdict === "verified").length;
  const falseCount = data.claims.filter((c) => c.verdict === "false").length;
  const passed = data.topic_ok && verifiedCount >= 2 && falseCount === 0;

  await must(
    db().from("topics").update(
      opts.candidate
        ? passed
          ? { checked_at: new Date().toISOString(), notes: data.notes }
          : { status: "rejected", notes: `Doğrulama geçmedi, aday elendi: ${data.notes}` }
        : { status: passed ? "verified" : "approved", notes: passed ? data.notes : `⚠ Doğrulama geçmedi: ${data.notes}` }
    ).eq("id", topic.id),
    "doğrulama sonucunu kaydetme"
  );

  return { passed, claims, notes: data.notes, usage };
}

/* ───────────── script ───────────── */

const ScriptOut = z.object({
  title: z.string().min(3),
  hook: z.string().default(""),
  sections: z.array(z.object({ heading: z.string(), text: z.string(), visual_notes: z.string().optional() })).min(1),
  full_text: z.string().min(50),
  est_duration_sec: z.coerce.number().int().optional(),
});

/** reviseNotes: risk ajanının bulduğu sorunlar — yeni versiyon bunları düzelterek yazılır. */
export async function stepScript(topicId: string, reviseNotes?: unknown) {
  const topic = await getTopic(topicId);
  if (!["verified", "scripted", "ready"].includes(topic.status)) {
    throw new HttpError(`Senaryo için konu doğrulanmış olmalı (şu an: ${topic.status})`, 409);
  }
  const channel = await getChannel(topic.channel_id);

  const { data: claimRows, error: cErr } = await db()
    .from("claims").select("*").eq("topic_id", topic.id).in("verdict", ["verified", "disputed"]);
  if (cErr) throw new Error(cErr.message);
  const claims = (claimRows ?? []) as Claim[];
  if (!claims.some((c) => c.verdict === "verified")) throw new HttpError("Doğrulanmış iddia yok; önce verify çalıştırın", 409);

  const { data: last } = await db()
    .from("scripts").select("version, full_text").eq("topic_id", topic.id)
    .order("version", { ascending: false }).limit(1).maybeSingle();

  const { data, usage } = await runAgent({
    agent: "script",
    channel,
    topicId: topic.id,
    input: {
      title: topic.title,
      angle: topic.angle,
      summary: topic.summary,
      claims: claims.map((c) => ({ claim: c.claim, verdict: c.verdict, evidence: c.evidence })),
      ...(reviseNotes
        ? { revise: { previous_text: last?.full_text, issues_to_fix: reviseNotes,
            instruction: "Önceki metni bu sorunları tamamen giderecek şekilde yeniden yaz." } }
        : {}),
    },
    schema: ScriptOut,
    maxTokens: 16000,
  });

  const wordCount = data.full_text.trim().split(/\s+/).length;
  const { data: script, error } = await db()
    .from("scripts")
    .insert({
      topic_id: topic.id, channel_id: channel.id, version: (last?.version ?? 0) + 1,
      title: data.title, hook: data.hook, sections: data.sections, full_text: data.full_text,
      word_count: wordCount, est_duration_sec: data.est_duration_sec ?? Math.round((wordCount / 140) * 60),
    })
    .select()
    .single();
  if (error) throw new Error(error.message);

  await must(db().from("topics").update({ status: "scripted" }).eq("id", topic.id), "konu durumu (scripted)");
  return { script, usage };
}

/* ───────────── visuals ───────────── */

const VisualsOut = z.object({
  plan: z.array(z.object({
    index: z.number().int(),
    queries: z.array(z.string()).min(1),
    entities: z.array(z.string()).optional().default([]).transform((a) => a.map((x) => x.trim()).filter(Boolean).slice(0, 4)),
    on_screen_text: z.string().optional().default(""),
    mood: z.string().optional().default("calm"),
  })).min(1),
});

export async function stepVisuals(scriptId: string) {
  const script = await getScript(scriptId);
  const channel = await getChannel(script.channel_id);
  const { data, usage } = await runAgent({
    agent: "visuals",
    channel,
    topicId: script.topic_id,
    input: {
      hook: script.hook,
      sections: script.sections.map((s, i) => ({ index: i, heading: s.heading, text: s.text, visual_notes: s.visual_notes })),
    },
    schema: VisualsOut,
    maxTokens: 5000,
    webSearch: false,
  });
  const plan = data.plan.sort((a, b) => a.index - b.index);
  const { error } = await db().from("scripts").update({ visual_plan: plan }).eq("id", script.id);
  if (error) throw new Error(error.message);
  return { plan, usage };
}

/* ───────────── shorts ───────────── */

const ShortsOut = z.object({
  shorts: z.array(z.object({
    title: z.string().min(3),
    hook: z.string().default(""),
    on_screen_text: z.string().optional(),
    text: z.string().min(20),
    duration_sec: z.coerce.number().int().optional(),
    broll_queries: z.array(z.string()).default([]),
  })).min(1),
});

export async function stepShorts(scriptId: string, count = 3) {
  const script = await getScript(scriptId);
  const channel = await getChannel(script.channel_id);
  const { data, usage } = await runAgent({
    agent: "shorts",
    channel,
    topicId: script.topic_id,
    input: { count, title: script.title, hook: script.hook, sections: script.sections },
    schema: ShortsOut,
    maxTokens: 6000,
    webSearch: false,
  });
  const { data: shorts, error } = await db()
    .from("shorts")
    .insert(
      data.shorts.slice(0, count).map((s) => ({
        script_id: script.id, topic_id: script.topic_id, channel_id: script.channel_id, kind: "derived",
        title: s.title.slice(0, 100), hook: s.hook, text: s.text,
        on_screen_text: s.on_screen_text?.trim().split(/\s+/).slice(0, 5).join(" ") || null,
        duration_sec: s.duration_sec ?? Math.round(s.text.split(/\s+/).length / 2.3),
        broll_queries: s.broll_queries.slice(0, 5),
      }))
    )
    .select();
  if (error) throw new Error(error.message);
  return { shorts, usage };
}

/* ───────────── seo ───────────── */

const SeoOut = z.object({
  titles: z.array(z.string()).min(1),
  description: z.string(),
  tags: z.array(z.string()).default([]),
  hashtags: z.array(z.string()).default([]),
  chapters: z.array(z.object({ time: z.string(), label: z.string() })).optional(),
  thumbnail_text: z.string().optional(),
  thumbnail_highlight: z.string().optional(),
  thumbnail_tag: z.string().optional(),
});

function sectionStarts(hook: string | null, sections: { heading: string; text: string }[], takes: VoiceTake[]) {
  const dur = (idx: number, text: string) => {
    const t = takes.find((x) => x.section_index === idx);
    return t?.duration_sec ? Number(t.duration_sec) : (text.split(/\s+/).length / 140) * 60;
  };
  let t = dur(-1, hook || "");
  return sections.map((s, i) => {
    const start = Math.round(t);
    t += dur(i, s.text);
    return { heading: s.heading, start_sec: start };
  });
}

export async function stepSeoLong(scriptId: string) {
  const script = await getScript(scriptId);
  const topic = await getTopic(script.topic_id);
  const channel = await getChannel(script.channel_id);
  const { data: takes } = await db().from("voice_takes").select("*").eq("script_id", script.id);
  const { data, usage } = await runAgent({
    agent: "seo",
    channel,
    topicId: topic.id,
    input: {
      kind: "long", title: script.title, hook: script.hook,
      sections: sectionStarts(script.hook, script.sections, (takes ?? []) as VoiceTake[]),
      summary: topic.summary, sources: topic.sources,
      trend: await trendForSeo(channel.id, "long"),
    },
    schema: SeoOut,
    maxTokens: 5000,
  });
  const { error } = await db().from("scripts").update({ seo: lintSeo(data, "long") }).eq("id", script.id);
  if (error) throw new Error(error.message);
  return { seo: data, usage };
}

export async function stepSeoShort(shortId: string) {
  const short = await getShort(shortId);
  const topic = short.topic_id ? await getTopic(short.topic_id) : null;
  const channelId = short.channel_id ?? topic?.channel_id;
  if (!channelId) throw new HttpError("Short'un kanalı yok", 409);
  const channel = await getChannel(channelId);
  const sourceRef = (short.source_ref ?? {}) as { label?: string; url?: string };
  const { data, usage } = await runAgent({
    agent: "seo",
    channel,
    topicId: topic?.id,
    shortId: short.id,
    input: {
      kind: "short", title: short.title, text: short.text, series: short.series, occasion: short.occasion,
      sources: topic?.sources ?? (sourceRef.url ? [{ title: sourceRef.label, url: sourceRef.url }] : []),
      source_label: sourceRef.label ?? null,
      trend: await trendForSeo(channel.id, "short"),
    },
    schema: SeoOut,
    maxTokens: 4000,
    webSearch: false, // short SEO'su için aramaya gerek yok, kotayı koru
  });
  const { error } = await db().from("shorts").update({ seo: lintSeo(data, "short") }).eq("id", short.id);
  if (error) throw new Error(error.message);
  return { seo: data, usage };
}

/* ───────────── risk ───────────── */

const RiskOut = z.object({
  risk_level: z.enum(["low", "medium", "high"]),
  monetization_ok: z.boolean(),
  summary: z.string().optional().default(""),
  issues: z.array(z.object({
    type: z.string(), severity: z.string(), where: z.string().optional(),
    excerpt: z.string().optional(), fix: z.string().optional(),
  })).default([]),
});

export async function stepRisk(scriptId: string) {
  const script = await getScript(scriptId);
  const channel = await getChannel(script.channel_id);
  const [{ data: claims }, { data: shorts }] = await Promise.all([
    db().from("claims").select("claim, verdict").eq("topic_id", script.topic_id),
    db().from("shorts").select("id, title, text, seo").eq("script_id", script.id),
  ]);
  const { data, usage } = await runAgent({
    agent: "risk",
    channel,
    topicId: script.topic_id,
    input: {
      title: script.title, full_text: script.full_text, seo: script.seo,
      shorts: (shorts ?? []).map((s, i) => ({ n: i + 1, title: s.title, text: s.text, seo: s.seo })),
      claims: claims ?? [],
    },
    schema: RiskOut,
    maxTokens: 6000,
  });
  const { error } = await db().from("scripts").update({ risk: data }).eq("id", script.id);
  if (error) throw new Error(error.message);
  return { risk: data, usage };
}

/* ───────────── okunuş (seslendirme öncesi) ───────────── */

const PronounceOut = z.object({ pronunciations: z.record(z.string(), z.string()).default({}) });

/** Yabancı isim/kısaltmaların Türkçe okunuşunu çıkarır; yalnızca seslendirmeye uygulanır (altyazı değişmez). */
export async function stepPronounce(scriptId: string) {
  const script = await getScript(scriptId);
  const channel = await getChannel(script.channel_id);
  const { data: shorts } = await db().from("shorts").select("text").eq("script_id", script.id);
  const text = [script.hook ?? "", script.full_text ?? "", ...(shorts ?? []).map((x) => x.text)].join("\n\n");
  const { data, usage } = await runAgent({
    agent: "pronounce", channel, topicId: script.topic_id,
    input: { text }, schema: PronounceOut, maxTokens: 3000, webSearch: false,
  });
  // Metinde gerçekten geçen, makul uzunluktaki anahtarlar kalsın (model uydurmasın / tüm cümleyi yazmasın)
  const clean = Object.fromEntries(Object.entries(data.pronunciations)
    .filter(([k, v]) => k.trim().length >= 2 && k.length <= 60 && v.trim() && v.length <= 80 && text.includes(k)
      && !/\d|\./.test(k) && v.toLocaleLowerCase("tr") !== k.toLocaleLowerCase("tr"))
    .map(([k, v]) => [k.trim(), v.trim()]));
  await must(db().from("scripts").update({ pronunciations: clean }).eq("id", script.id), "okunuş kaydı");
  return { pronunciations: clean, usage };
}

/* ───────────── editör (konu seçimi) ───────────── */

const EditorOut = z.object({
  decisions: z.array(z.object({
    id: z.string(),
    decision: z.enum(["approve", "reject"]),
    reason: z.string().default(""),
  })),
});

/** Bekleyen konuları değerlendirir; en iyi `maxApprove` tanesini onaylar, zayıfları reddeder. */
export async function stepEditor(channelId: string, maxApprove: number) {
  const channel = await getChannel(channelId);
  const [{ data: pending }, { data: recent }] = await Promise.all([
    db().from("topics").select("id, title, angle, summary, why_now, score, sources")
      .eq("channel_id", channelId).eq("status", "pending").order("score", { ascending: false }).limit(15),
    db().from("topics").select("title, status").eq("channel_id", channelId)
      .in("status", ["approved", "verified", "scripted", "ready", "published"])
      .order("created_at", { ascending: false }).limit(30),
  ]);
  if (!pending?.length) return { approved: 0, rejected: 0, usage: null };

  const { data, usage } = await runAgent({
    agent: "editor",
    channel,
    input: {
      max_approve: maxApprove,
      pending,
      recent_titles: (recent ?? []).map((r) => r.title),
      trend_insights: await trendBrief(channelId, "long"),
      upcoming_occasions: occasionsInput(channel),
    },
    schema: EditorOut,
    maxTokens: 4000,
    webSearch: false,
  });

  const ids = new Set(pending.map((p) => p.id));
  let approved = 0, rejected = 0;
  for (const d of data.decisions) {
    if (!ids.has(d.id)) continue; // modelin uydurduğu id'leri yok say
    const approve = d.decision === "approve" && approved < maxApprove;
    await must(db().from("topics").update({
      status: approve ? "approved" : "rejected",
      notes: `🤖 Editör: ${d.reason}`.slice(0, 1000),
    }).eq("id", d.id), "editör kararı");
    approve ? approved++ : rejected++;
  }
  return { approved, rejected, usage };
}

/* ───────────── v2: trend girdileri ───────────── */

/** Modeller boş alanlara null yazabiliyor; opsiyonel alanlar için null → yok sayılır. */
function stripNulls(v: unknown): unknown {
  if (Array.isArray(v)) return v.filter((x) => x !== null).map(stripNulls);
  if (v && typeof v === "object") {
    return Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => x !== null).map(([k, x]) => [k, stripNulls(x)]));
  }
  return v;
}

const settingsOf = (c: Channel) => (c.settings ?? {}) as Record<string, unknown>;

export async function trendBrief(channelId: string, format: "long" | "short") {
  return briefInsights((await latestTrend(channelId, format))?.insights);
}

async function trendForSeo(channelId: string, format: "long" | "short") {
  const i = (await latestTrend(channelId, format))?.insights;
  return i ? { keywords: (i.keywords ?? []).slice(0, 15), title_patterns: (i.title_patterns ?? []).slice(0, 6) } : null;
}

/** Dini kanallarda önümüzdeki 10 günün özel günleri; diğer kanallarda yok. */
export function occasionsInput(channel: Channel) {
  if (settingsOf(channel).religious !== true) return null;
  const list = upcomingOccasions(istanbulToday(), 10);
  return list.length ? list : null;
}

/* ───────────── v2: trend analizi (YouTube Data API + trend ajanı) ───────────── */

const TrendOut = z.preprocess(stripNulls, z.object({
  summary: z.string().default(""),
  winning_topics: z.array(z.object({ topic: z.string(), why: z.string().optional(), examples: z.array(z.string()).default([]) })).default([]),
  title_patterns: z.array(z.string()).default([]),
  hooks: z.array(z.string()).default([]),
  thumbnail_words: z.array(z.string()).default([]),
  ideal_length_min: z.coerce.string().optional(),
  ideal_length_sec: z.coerce.string().optional(),
  keywords: z.array(z.string()).default([]),
  avoid: z.array(z.string()).default([]),
  content_ideas: z.array(z.object({ title: z.string(), angle: z.string().optional() })).default([]),
}));

/** Nişte en hızlı izlenen videoları çeker, kalıpları çıkarır, trend_reports'a yazar. */
export async function stepTrend(channelId: string, format: "long" | "short") {
  if (!youtubeDataConfigured()) throw new HttpError("YOUTUBE_API_KEY tanımlı değil (Ayarlar → Bağlantılar)", 409);
  const channel = await getChannel(channelId);
  const tq = (settingsOf(channel).trend_queries ?? {}) as Record<string, string[] | undefined>;
  const queries = (tq[format]?.length ? tq[format]! : [channel.niche]).slice(0, 6);
  const videos = await topVideos(queries, format, 40);
  if (videos.length < 5) throw new Error(`Trend analizi için yeterli video bulunamadı (${videos.length})`);

  const { data, usage } = await runAgent({
    agent: "trend",
    channel,
    input: {
      format,
      videos: videos.map((v) => ({
        title: v.title, channel: v.channel, views: v.views, views_per_day: v.views_per_day,
        duration_sec: v.duration_sec, published_at: v.published_at.slice(0, 10), tags: v.tags.slice(0, 8), description: v.description.slice(0, 160),
      })),
    },
    schema: TrendOut,
    maxTokens: 5000,
    webSearch: false,
  });

  const { data: report, error } = await db().from("trend_reports").insert({
    channel_id: channel.id, format, queries,
    videos: videos.map(({ id, title, channel: ch, views, views_per_day, duration_sec, published_at }) =>
      ({ id, title, channel: ch, views, views_per_day, duration_sec, published_at })),
    insights: data,
  }).select().single();
  if (error) throw new Error(error.message);
  // Eski raporları temizle (kanal ve format başına son 4 kalsın) — best-effort
  const { data: old } = await db().from("trend_reports").select("id").eq("channel_id", channel.id).eq("format", format)
    .order("created_at", { ascending: false }).range(4, 50);
  if (old?.length) await db().from("trend_reports").delete().in("id", old.map((r) => r.id));
  return { report, usage };
}

/* ───────────── v2: bağımsız short serisi ───────────── */

const SourceRefZ = z.object({
  label: z.string().optional(), collection: z.string().optional(), number: z.coerce.string().optional(),
  narrator: z.string().optional(), url: z.string().url().optional().catch(undefined),
}).partial().default({});

const SeriesOut = z.preprocess(stripNulls, z.object({
  shorts: z.array(z.object({
    series: z.string().default("genel"),
    occasion: z.string().optional(),
    title: z.string().min(3),
    hook: z.string().default(""),
    on_screen_text: z.string().optional(),
    text: z.string().min(40),
    duration_sec: z.coerce.number().int().optional(),
    source_ref: SourceRefZ,
    broll_queries: z.array(z.string()).default([]),
    entities: z.array(z.string()).default([]),
    mood: z.string().optional(),
  })).min(1),
}));

/** Ağırlıklı ve dönüşümlü seri planı: son 14 günde az kullanılan seri öne geçer. */
function planSeries(series: { key: string; weight?: number }[], usedCounts: Record<string, number>, n: number): string[] {
  if (!series.length) return Array(n).fill("genel");
  const used = { ...usedCounts };
  const out: string[] = [];
  for (let i = 0; i < n; i++) {
    const pick = [...series].sort((a, b) =>
      (used[a.key] ?? 0) / (a.weight ?? 1) - (used[b.key] ?? 0) / (b.weight ?? 1))[0];
    out.push(pick.key);
    used[pick.key] = (used[pick.key] ?? 0) + 1;
  }
  return out;
}

/** Bir kanal için `forDate` günü yayınlanacak `count` bağımsız short yazar (durum: draft). */
export async function stepShortSeries(channelId: string, forDate: string, count: number) {
  const channel = await getChannel(channelId);
  const st = settingsOf(channel);
  const series = (Array.isArray(st.short_series) ? st.short_series : []) as { key: string; label: string; brief?: string; weight?: number }[];

  const since = addDays(istanbulToday(), -14);
  const [{ data: recent }, { data: sameDay }] = await Promise.all([
    db().from("shorts").select("title, series, source_ref").eq("channel_id", channel.id).eq("kind", "standalone")
      .gte("created_at", `${since}T00:00:00Z`).order("created_at", { ascending: false }).limit(120),
    db().from("shorts").select("occasion").eq("channel_id", channel.id).eq("kind", "standalone").eq("for_date", forDate).neq("status", "rejected"),
  ]);
  const usedCounts: Record<string, number> = {};
  for (const r of recent ?? []) if (r.series) usedCounts[r.series] = (usedCounts[r.series] ?? 0) + 1;

  // Özel gün shortu günde bir kez (Cuma, kandil…) — yalnızca dini kanallarda
  const occasions = st.religious === true ? occasionsFor(forDate) : [];
  const occasionDone = (sameDay ?? []).some((x) => x.occasion);
  const plan = planSeries(series, usedCounts, count);
  if (occasions.length && !occasionDone) plan[0] = "ozel-gun";

  const { data, usage } = await runAgent({
    agent: "short_series",
    channel,
    input: {
      for_date: forDate,
      day_month: trDayMonth(forDate),
      count,
      plan,
      series,
      occasions: occasions.length && !occasionDone ? occasions : [],
      trend_insights: await trendBrief(channel.id, "short"),
      exclude_titles: [
        ...(recent ?? []).map((r) => r.title),
        ...((st.past_short_titles as string[] | undefined) ?? []),
      ].slice(0, 150),
      exclude_sources: (recent ?? []).map((r) => (r.source_ref as { label?: string } | null)?.label).filter(Boolean).slice(0, 80),
    },
    schema: SeriesOut,
    maxTokens: 9000,
    searchRecency: null,
  });

  const rows = data.shorts.slice(0, count).map((x) => ({
    kind: "standalone", channel_id: channel.id, for_date: forDate, status: "draft",
    series: x.series.slice(0, 40), occasion: x.occasion || null,
    title: x.title.slice(0, 100), hook: x.hook, text: x.text,
    on_screen_text: x.on_screen_text?.trim().split(/\s+/).slice(0, 5).join(" ") || null,
    duration_sec: x.duration_sec ?? Math.round(x.text.split(/\s+/).length / 2.3),
    source_ref: x.source_ref ?? {}, broll_queries: x.broll_queries.slice(0, 5),
    entities: x.entities.map((e) => e.trim()).filter(Boolean).slice(0, 3), mood: x.mood ?? (st.religious ? "calm" : "mysterious"),
  }));
  const { data: inserted, error } = await db().from("shorts").insert(rows).select();
  if (error) throw new Error(error.message);
  return { shorts: inserted as Short[], usage };
}

const CheckOut = z.preprocess(stripNulls, z.object({
  ok: z.boolean(),
  risk_level: z.enum(["low", "medium", "high"]).default("low"),
  summary: z.string().default(""),
  checked: z.array(z.object({ claim: z.string(), verdict: z.string(), source: z.string().optional() })).default([]),
  issues: z.array(z.object({ type: z.string(), fix: z.string().optional() })).default([]),
  fixed: z.object({
    title: z.string().optional(), text: z.string().min(40).optional(), on_screen_text: z.string().optional(),
    source_ref: SourceRefZ.optional(),
  }).optional(),
}));

/** Bağımsız short'u kaynaklarla doğrular + risk kontrolü. Geçerse verified, geçmezse rejected (temizlikte silinir). */
export async function stepShortCheck(shortId: string) {
  const short = await getShort(shortId);
  if (short.kind !== "standalone" || !short.channel_id) throw new HttpError("Yalnızca bağımsız short doğrulanır", 409);
  const channel = await getChannel(short.channel_id);
  const { data, usage } = await runAgent({
    agent: "short_check",
    channel,
    shortId: short.id,
    input: {
      for_date: short.for_date, series: short.series, occasion: short.occasion,
      title: short.title, on_screen_text: short.on_screen_text, text: short.text, source_ref: short.source_ref,
    },
    schema: CheckOut,
    maxTokens: 5000,
    searchRecency: null,
  });
  const passed = data.ok && data.risk_level !== "high";
  const fix = passed ? data.fixed : undefined;
  await must(db().from("shorts").update({
    status: passed ? "verified" : "rejected",
    checks: { ok: data.ok, risk_level: data.risk_level, summary: data.summary, checked: data.checked, issues: data.issues },
    notes: passed ? data.summary.slice(0, 500) : `Doğrulama/risk geçmedi: ${data.summary}`.slice(0, 1000),
    ...(fix?.title ? { title: fix.title.slice(0, 100) } : {}),
    ...(fix?.text ? { text: fix.text, duration_sec: Math.round(fix.text.split(/\s+/).length / 2.3) } : {}),
    ...(fix?.on_screen_text ? { on_screen_text: fix.on_screen_text.split(/\s+/).slice(0, 5).join(" ") } : {}),
    ...(fix?.source_ref && Object.keys(fix.source_ref).length ? { source_ref: { ...short.source_ref, ...fix.source_ref } } : {}),
  }).eq("id", short.id), "short doğrulama sonucu");
  return { passed, check: data, usage };
}
