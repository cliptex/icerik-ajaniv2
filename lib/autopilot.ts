import "server-only";
import { db, must } from "./supabase";
import { researchTopics } from "./pipeline";
import {
  stepEditor, stepPronounce, stepRisk, stepScript, stepSeoLong, stepSeoShort, stepShortCheck, stepShorts, stepShortSeries,
  stepTrend, stepVerify, stepVisuals,
} from "./steps";
import { addDays, istanbulToday } from "./occasions";
import { latestTrend, trendStale } from "./trends";
import { youtubeDataConfigured } from "./youtube-data";
import { formatOf, stepAmbientPlan, stepBlockyShorts, stepQuranShorts, stepTextShorts } from "./production";
import type { Channel, FullScript } from "./types";
import { enqueueVoice, getVoiceProfile } from "./voice";
import { kickWorker } from "./worker";

/**
 * Otomatik pilot: her çağrıda hattı TEK adım ilerletir (Vercel 300 sn sınırı yüzünden).
 * Öncelik: yarım kalan videoyu bitir → senaryo → doğrulama → editör kararı → yeni araştırma.
 *
 * Kanal ayarları (channels.settings):
 *   autopilot (varsayılan true)  — bu kanal otomatik çalışsın mı
 *   daily_videos (varsayılan 1)  — günde kaç konu onaylansın
 *   daily_topics (varsayılan 4)  — araştırmada kaç aday üretilsin
 *   daily_shorts (varsayılan 0)  — günde kaç BAĞIMSIZ short (seri) üretilsin (v2)
 *   shorts_per_video (vars. 1)   — her uzun videodan kaç short türesin
 */
export interface StepResult {
  idle: boolean;
  action: string;
  detail?: string;
  topic_id?: string;
  channel?: string;
  error?: string;
}

const MAX_AUTO_ERRORS = 3;

// Çalışan adımın adını panele yazmak için (autopilot_state.running)
let announce: (label: string) => Promise<void> = async () => {};
const MAX_SCRIPT_VERSIONS = 3; // risk yüksekse en fazla 2 kez yeniden yaz
const RESEARCH_RETRY_MS = 60 * 60 * 1000;

function istanbulDayStart(): Date {
  // Europe/Istanbul = UTC+3 (yaz saati yok)
  const now = new Date(Date.now() + 3 * 3600e3);
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) - 3 * 3600e3);
}

async function activeChannels(): Promise<Channel[]> {
  const { data } = await db().from("channels").select("*").order("created_at");
  return ((data ?? []) as Channel[]).filter((c) => (c.settings as Record<string, unknown>)?.autopilot !== false);
}

// Google yoğunluğu / zaman aşımı / kota gibi geçici hatalar konunun hata hakkını yemez
const TRANSIENT = /zaman aşımı|aborted|high demand|overloaded|unavailable|kota|quota|429|503|504|rate limit/i;

async function bumpError(topicId: string, msg: string) {
  const { data } = await db().from("topics").select("auto_errors").eq("id", topicId).single();
  if (TRANSIENT.test(msg)) {
    await must(db().from("topics").update({ notes: `⏳ Geçici hata, sonraki turda tekrar denenecek: ${msg}`.slice(0, 1000) }).eq("id", topicId), "geçici hata notu");
    return;
  }
  const n = (data?.auto_errors ?? 0) + 1;
  await must(db().from("topics").update({
    auto_errors: n,
    notes: `⚠ Otomatik hat hatası (${n}/${MAX_AUTO_ERRORS}): ${msg}`.slice(0, 1000),
  }).eq("id", topicId), "hata sayacı");
}

async function latestScript(topicId: string): Promise<FullScript | null> {
  const { data } = await db().from("scripts").select("*").eq("topic_id", topicId)
    .order("version", { ascending: false }).limit(1).maybeSingle();
  return (data as FullScript) ?? null;
}

/** Konu bazlı adımı yürütür; hata olursa sayaç artırır. */
async function onTopic(topicId: string, channel: string, action: string, fn: () => Promise<string | void>): Promise<StepResult> {
  // Panelin "Ajanlar" bölümü hangi konunun işlendiğini göstersin
  const { data: tt } = await db().from("topics").select("title").eq("id", topicId).maybeSingle();
  await announce(`[${channel}] ${action}${tt?.title ? ` — ${tt.title}` : ""}`);
  try {
    const detail = (await fn()) || undefined;
    return { idle: false, action, detail, topic_id: topicId, channel };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await bumpError(topicId, `${action}: ${msg}`);
    return { idle: false, action, topic_id: topicId, channel, error: msg };
  }
}

export async function advanceOnce(): Promise<StepResult> {
  const all = await activeChannels();
  // v3 sessiz kanallar (ambiyans / yazılı shorts) kendi hattında; eski hat yalnızca formatı olmayan kanallarda çalışır
  const v3 = all.filter((c) => formatOf(c));
  if (v3.length) {
    const r = await advanceProductions(v3);
    if (r) return r;
  }
  const channels = all.filter((c) => !formatOf(c));
  if (!channels.length) return { idle: true, action: v3.length ? "Yapılacak iş yok — günlük üretim planlandı" : "Otomatik pilot kapalı" };
  const chIds = channels.map((c) => c.id);
  const chName = (id: string) => channels.find((c) => c.id === id)?.name ?? "";

  // Senaryolu konularda en yeni önce: günlük video kotası güncel konuya gitsin (haber/spor eskiyor)
  const topicsIn = async (status: string, newestFirst = false) => {
    const { data } = await db().from("topics").select("id, channel_id, title, notes, auto_errors, status")
      .in("channel_id", chIds).eq("status", status).lt("auto_errors", MAX_AUTO_ERRORS)
      .order("approved_at", { ascending: !newestFirst, nullsFirst: false }).limit(newestFirst ? 100 : 5); // seslendirme kuyruğu birikince eski konular dışarıda kalmasın
    return data ?? [];
  };

  /* 0) Ses profili sonradan eklendiyse: sesi bekleyen hazır paketleri seslendirmeye geri al */
  if (await getVoiceProfile()) {
    await must(db().from("topics").update({ status: "scripted" })
      .eq("status", "ready").like("notes", "%Ses profili olmadığı için%"), "sesi bekleyen paketleri geri alma");
  }

  /* 0) "Seslendirme başarısız" diye hazıra düşen konu sonradan seslendirildiyse videoya devam etsin */
  {
    const { data: stale } = await db().from("topics").select("id").eq("status", "ready").like("notes", "⚠ Otomatik seslendirme%");
    for (const t of stale ?? []) {
      const s = await latestScript(t.id);
      if (!s) continue;
      const { data: vj } = await db().from("render_jobs").select("status").eq("kind", "voice").eq("script_id", s.id)
        .order("created_at", { ascending: false }).limit(1);
      if (vj?.[0] && vj[0].status !== "failed") {
        await must(db().from("topics").update({ status: "scripted", auto_errors: 0, notes: "🎙 Seslendirme yeniden denendi; video hattına alındı" })
          .eq("id", t.id), "konuyu hatta geri alma");
      }
    }
  }

  /* 1) Senaryosu yazılmış konuyu paket haline getir */
  for (const t of await topicsIn("scripted", true)) {
    const s = await latestScript(t.id);
    const ch = chName(t.channel_id);
    if (!s) {
      return onTopic(t.id, ch, "Senaryo yazılıyor", async () => { await stepScript(t.id); });
    }
    // Senaryo hedef süreye göre çok kısaysa (zayıf/yedek model) bir kez genişlettir
    const ch_ = channels.find((c) => c.id === t.channel_id);
    const targetWords = (ch_?.target_length_min ?? 8) * 140;
    if (s.version < 2 && (s.word_count ?? 0) < targetWords * 0.7) {
      return onTopic(t.id, ch, `Senaryo kısa (${s.word_count} kelime) → genişletiliyor`, async () => {
        await stepScript(t.id, [{
          type: "length", severity: "medium",
          fix: `Metin ${s.word_count} kelime; en az ${Math.round(targetWords * 0.9)} kelime olmalı. Yeni bilgi UYDURMA: ` +
            "doğrulanmış iddiaları derinleştir, bağlam/karşılaştırma/örnek ekle. Doğrulanmış listede olmayan istatistik varsa çıkar.",
        }]);
      });
    }
    if (!s.visual_plan?.length) {
      return onTopic(t.id, ch, "Görsel plan hazırlanıyor", async () => { await stepVisuals(s.id); });
    }
    const { data: shorts } = await db().from("shorts").select("id, seo").eq("script_id", s.id).order("created_at");
    if (!shorts?.length) {
      return onTopic(t.id, ch, "Shorts yazılıyor", async () => {
        const perVideo = Number((ch_?.settings as Record<string, unknown> | undefined)?.shorts_per_video ?? 1);
        const r = await stepShorts(s.id, Math.max(1, Math.min(perVideo, 5)));
        return `${r.shorts?.length ?? 0} short`;
      });
    }
    if (!(s.seo as { titles?: string[] })?.titles?.length) {
      return onTopic(t.id, ch, "SEO hazırlanıyor", async () => { await stepSeoLong(s.id); });
    }
    const noSeo = shorts.find((x) => !(x.seo as { titles?: string[] })?.titles?.length);
    if (noSeo) {
      return onTopic(t.id, ch, "Short SEO hazırlanıyor", async () => { await stepSeoShort(noSeo.id); });
    }
    const risk = s.risk as { risk_level?: string; issues?: unknown[]; summary?: string };
    if (!risk?.risk_level) {
      return onTopic(t.id, ch, "Risk kontrolü", async () => {
        const r = await stepRisk(s.id);
        return `risk: ${r.risk.risk_level}`;
      });
    }
    if (risk.risk_level === "high") {
      if (s.version < MAX_SCRIPT_VERSIONS) {
        return onTopic(t.id, ch, `Risk yüksek → senaryo düzeltiliyor (v${s.version + 1})`, async () => {
          await stepScript(t.id, risk.issues);
        });
      }
      await must(db().from("topics").update({
        status: "rejected", notes: `🤖 ${s.version} denemede risk düşürülemedi: ${risk.summary ?? ""}`.slice(0, 1000),
      }).eq("id", t.id), "riskli konuyu eleme");
      return { idle: false, action: "Riskli konu elendi", topic_id: t.id, channel: ch };
    }
    // Seslendirme öncesi yabancı isim/kısaltma okunuşları (IMDb → ay em di bi). Ses zaten bittiyse gereksiz.
    if ((s as { pronunciations?: unknown }).pronunciations == null) {
      const { data: vj } = await db().from("render_jobs").select("status").eq("kind", "voice").eq("script_id", s.id)
        .order("created_at", { ascending: false }).limit(1);
      if (!vj?.[0] || vj[0].status === "queued") {
        return onTopic(t.id, ch, "Okunuşlar çıkarılıyor", async () => {
          const r = await stepPronounce(s.id);
          return `${Object.keys(r.pronunciations).length} ifade`;
        });
      }
    }
    // Risk tamam → (ses profili varsa) senin sesinle seslendir → videoları render et → hazır
    const media = await advanceMedia(t, s, ch, risk, ch_);
    if (media === "wait") continue;      // worker'da iş sürüyor, diğer konulara geç
    return media;
  }

  /* 1b) Bağımsız short serileri (v2): doğrula → SEO → ses → video → hazır; eksikse yeni seri yaz */
  const shortStep = await advanceStandaloneShorts(channels);
  if (shortStep) return shortStep;

  /* 2) Doğrulanmış konunun senaryosu */
  for (const t of await topicsIn("verified")) {
    return onTopic(t.id, chName(t.channel_id), "Senaryo yazılıyor", async () => {
      const r = await stepScript(t.id);
      return `${r.script.word_count} kelime`;
    });
  }

  /* 3) Onaylı konuyu doğrula (doğrulamayı geçemeyen elenir) */
  for (const t of await topicsIn("approved")) {
    if (t.notes?.startsWith("⚠ Doğrulama geçmedi")) {
      await must(db().from("topics").update({ status: "rejected" }).eq("id", t.id), "doğrulanamayan konuyu eleme");
      // Kanalın bugünkü videosu boşa düşmesin: aynı gün yeniden araştırma yapılabilsin (günde en çok 3 araştırma)
      const ch = channels.find((c) => c.id === t.channel_id);
      if (ch) await setSetting(ch, { last_research_at: null });
      return { idle: false, action: "Doğrulanamayan konu elendi", detail: t.title, topic_id: t.id, channel: chName(t.channel_id) };
    }
    return onTopic(t.id, chName(t.channel_id), "İddialar doğrulanıyor", async () => {
      const r = await stepVerify(t.id);
      return r.passed ? `geçti (${r.claims?.length} iddia)` : `geçmedi: ${r.notes}`;
    });
  }

  /* 4) Editör: günlük kotaya göre bekleyen konulardan seç */
  const dayStart = istanbulDayStart().toISOString();
  for (const c of channels) {
    const settings = (c.settings ?? {}) as Record<string, unknown>;

    /* 3b) Trend raporu haftada bir (uzun + short): araştırma ve SEO bu kalıplarla çalışır */
    if (youtubeDataConfigured()) {
      const lastTry = settings.trend_try ? new Date(String(settings.trend_try)).getTime() : 0;
      if (Date.now() - lastTry > 6 * 3600e3) {
        for (const format of ["long", "short"] as const) {
          if (!trendStale(await latestTrend(c.id, format))) continue;
          await setSetting(c, { trend_try: new Date().toISOString() });
          await announce(`[${c.name}] YouTube trend analizi (${format === "long" ? "uzun video" : "shorts"})`);
          try {
            const r = await stepTrend(c.id, format);
            return { idle: false, action: "Trend analizi yapıldı", detail: `${format}: ${(r.report?.videos as unknown[] | undefined)?.length ?? 0} video`, channel: c.name };
          } catch (e) {
            return { idle: false, action: "Trend analizi", channel: c.name, error: (e as Error).message.slice(0, 500) };
          }
        }
      }
    }

    /* 4a) Elle uzun video modu (long_video: "manual"): editör otomatik seçmez; sen "Video yap" deyince hat başlar.
       Ajan her gün yalnızca konu adayı araştırır; 3 günden eski bekleyen adaylar silinir. */
    if (settings.long_video === "manual") {
      const cutoff = new Date(Date.now() - 3 * 24 * 3600e3).toISOString();
      await must(db().from("topics").delete().eq("channel_id", c.id).eq("status", "pending").lt("created_at", cutoff), "eski adayları temizleme");
      // Adaylar listede kalmadan önce doğrulanır; yanlış olan doğrudan elenir
      const { data: unchecked } = await db().from("topics").select("id, title").eq("channel_id", c.id).eq("status", "pending")
        .is("checked_at", null).lt("auto_errors", MAX_AUTO_ERRORS).order("score", { ascending: false, nullsFirst: false }).limit(1);
      for (const t of unchecked ?? []) {
        return onTopic(t.id, c.name, "Aday doğrulanıyor", async () => {
          const r = await stepVerify(t.id, { candidate: true });
          return r.passed ? `doğru (${r.claims?.length} iddia) — listede` : `elendi: ${r.notes}`;
        });
      }
      const last = settings.last_research_at ? new Date(String(settings.last_research_at)) : null;
      const lastTry = settings.last_research_try ? new Date(String(settings.last_research_try)).getTime() : 0;
      if ((last && last.toISOString() >= dayStart) || Date.now() - lastTry < RESEARCH_RETRY_MS) continue;
      const today = dayStart.slice(0, 10);
      const runsToday = settings.research_day === today ? Number(settings.research_runs ?? 0) : 0;
      if (runsToday >= 3) continue;
      await setSetting(c, { last_research_try: new Date().toISOString(), research_day: today, research_runs: runsToday + 1 });
      await announce(`[${c.name}] Uzun video için konu adayları araştırılıyor`);
      try {
        const r = await researchTopics(c.id, Number(settings.daily_topics ?? 4));
        await setSetting(c, { last_research_at: new Date().toISOString() });
        return { idle: false, action: "Konu adayları hazır", detail: `${r.topics?.length ?? 0} aday — Video yap dersen hazırlanır`, channel: c.name };
      } catch (e) {
        return { idle: false, action: "Araştırma", channel: c.name, error: (e as Error).message.slice(0, 500) };
      }
    }

    const quota = Number(settings.daily_videos ?? 1);
    // Doğrulamada elenen konu kotadan düşmez: sadece bugün onaylanıp hâlâ yaşayan konular sayılır
    const { count: todayCount } = await db().from("topics").select("id", { count: "exact", head: true })
      .eq("channel_id", c.id).gte("approved_at", dayStart).neq("status", "rejected");
    const left = quota - (todayCount ?? 0);
    if (left <= 0) continue;

    const { count: pendingCount } = await db().from("topics").select("id", { count: "exact", head: true })
      .eq("channel_id", c.id).eq("status", "pending");
    if (pendingCount) {
      await announce(`[${c.name}] Editör konuları değerlendiriyor`);
      try {
        const r = await stepEditor(c.id, left);
        // Hepsi reddedildiyse aynı gün yeniden araştırma yapılabilsin
        if (r.approved === 0) await setSetting(c, { last_research_at: null });
        return { idle: false, action: "Editör konu seçti", detail: `${r.approved} onay, ${r.rejected} ret`, channel: c.name };
      } catch (e) {
        return { idle: false, action: "Editör", channel: c.name, error: (e as Error).message.slice(0, 500) };
      }
    }

    /* 5) Bekleyen aday yoksa yeni araştırma (günde bir; hata olursa 1 saat sonra tekrar) */
    const last = settings.last_research_at ? new Date(String(settings.last_research_at)) : null;
    const lastTry = settings.last_research_try ? new Date(String(settings.last_research_try)).getTime() : 0;
    const researchedToday = last && last.toISOString() >= dayStart;
    if (researchedToday || Date.now() - lastTry < RESEARCH_RETRY_MS) continue;
    const today = dayStart.slice(0, 10);
    const runsToday = settings.research_day === today ? Number(settings.research_runs ?? 0) : 0;
    if (runsToday >= 3) continue; // aynı gün en çok 3 araştırma (Tavily kredisi)

    await setSetting(c, { last_research_try: new Date().toISOString(), research_day: today, research_runs: runsToday + 1 });
    await announce(`[${c.name}] Yeni konular araştırılıyor`);
    try {
      const r = await researchTopics(c.id, Number(settings.daily_topics ?? 4));
      await setSetting(c, { last_research_at: new Date().toISOString() });
      return { idle: false, action: "Yeni konular araştırıldı", detail: `${r.topics?.length ?? 0} aday`, channel: c.name };
    } catch (e) {
      return { idle: false, action: "Araştırma", channel: c.name, error: (e as Error).message.slice(0, 500) };
    }
  }

  return { idle: true, action: "Yapılacak iş yok — bugünkü kota doldu ya da bekleyen konu yok" };
}

async function setSetting(c: Channel, patch: Record<string, unknown>) {
  const { data } = await db().from("channels").select("settings").eq("id", c.id).single();
  const settings = { ...(data?.settings ?? {}), ...patch };
  await must(db().from("channels").update({ settings }).eq("id", c.id), "kanal ayarı");
  c.settings = settings;
}

/* ───────────── medya: seslendirme + render ───────────── */

async function advanceMedia(
  t: { id: string; title: string },
  s: FullScript,
  ch: string,
  risk: { risk_level?: string; summary?: string },
  channel?: Channel
): Promise<StepResult | "wait"> {
  const setReady = async (note: string) => {
    await must(db().from("topics").update({ status: "ready", notes: note.slice(0, 1000) }).eq("id", t.id), "konuyu hazır işaretleme");
  };

  const profile = await getVoiceProfile();
  if (!profile) {
    await setReady(`✅ Metinler hazır (risk: ${risk.risk_level}). 🎙 Ses profili olmadığı için seslendirme ve video seni bekliyor.`);
    return { idle: false, action: "Paket hazır (ses kaydı bekleniyor)", detail: t.title, topic_id: t.id, channel: ch };
  }

  // 1) Ses: tüm bölümler + shorts seslendirildi mi?
  const parts = [...(s.hook ? [-1] : []), ...s.sections.map((_, i) => i)];
  const [{ data: takes }, { data: shorts }] = await Promise.all([
    db().from("voice_takes").select("section_index").eq("script_id", s.id),
    db().from("shorts").select("id, audio_path").eq("script_id", s.id),
  ]);
  const have = new Set((takes ?? []).map((x) => x.section_index));
  const audioMissing = parts.some((i) => !have.has(i)) || (shorts ?? []).some((x) => !x.audio_path);

  const jobsFor = async (filter: { kind: string; script_id?: string; short_id?: string }) => {
    let q = db().from("render_jobs").select("id, status, attempts, error").eq("kind", filter.kind);
    if (filter.script_id) q = q.eq("script_id", filter.script_id);
    if (filter.short_id) q = q.eq("short_id", filter.short_id);
    const { data } = await q.order("created_at", { ascending: false }).limit(1);
    return data?.[0] ?? null;
  };

  if (audioMissing) {
    const vj = await jobsFor({ kind: "voice", script_id: s.id });
    if (vj && (vj.status === "queued" || vj.status === "rendering")) return "wait";
    if (vj?.status === "failed") {
      await setReady(`⚠ Otomatik seslendirme başarısız (${(vj.error ?? "").slice(0, 200)}). Metinler hazır, sesi panelden kaydedebilirsin.`);
      return { idle: false, action: "Seslendirme başarısız → elle kayda bırakıldı", topic_id: t.id, channel: ch };
    }
    // Günlük video kotası: bu kanaldan bugün başka senaryo seslendirmeye girdiyse sıradaki güne kalsın
    const quota = Number((channel?.settings as Record<string, unknown> | undefined)?.daily_videos ?? 1);
    const { data: todays } = await db().from("render_jobs").select("script_id, scripts!inner(channel_id)")
      .eq("kind", "voice").gte("created_at", istanbulDayStart().toISOString())
      .eq("scripts.channel_id", channel?.id ?? "").neq("script_id", s.id);
    if (channel && new Set((todays ?? []).map((x) => x.script_id)).size >= quota) return "wait";
    await announce(`[${ch}] Seslendirme kuyruğa ekleniyor`);
    await enqueueVoice(s.id);
    return { idle: false, action: "Senin sesinle seslendirme kuyruğa eklendi", detail: t.title, topic_id: t.id, channel: ch };
  }

  // 2) Video: uzun video + her short
  const targets = [
    { kind: "long", script_id: s.id } as { kind: string; script_id?: string; short_id?: string },
    ...(shorts ?? []).map((x) => ({ kind: "short", short_id: x.id })),
  ];
  const states = await Promise.all(targets.map(jobsFor));
  const toQueue = targets.filter((_, i) => !states[i]);
  if (toQueue.length) {
    await announce(`[${ch}] Video render kuyruğa ekleniyor`);
    const { error } = await db().from("render_jobs").insert(toQueue);
    if (error) throw new Error(error.message);
    await kickWorker();
    return { idle: false, action: "Video render kuyruğa eklendi", detail: `${toQueue.length} video`, topic_id: t.id, channel: ch };
  }
  if (states.some((x) => x && (x.status === "queued" || x.status === "rendering"))) return "wait";

  const failed = states.filter((x) => x?.status === "failed").length;
  await setReady(
    failed
      ? `⚠ ${failed} video render edilemedi; diğerleri hazır. Risk: ${risk.risk_level}.`
      : `✅ Video hazır — senin sesinle seslendirildi. Risk: ${risk.risk_level}. ${risk.summary ?? ""}`
  );
  return { idle: false, action: failed ? "Videolar kısmen hazır" : "🎬 Video hazır", detail: t.title, topic_id: t.id, channel: ch };
}

/* ───────────── v2: bağımsız short hattı ───────────── */

async function bumpShortError(shortId: string, msg: string) {
  if (TRANSIENT.test(msg)) {
    await must(db().from("shorts").update({ notes: `Geçici hata, sonraki turda tekrar denenecek: ${msg}`.slice(0, 1000) }).eq("id", shortId), "short geçici hata notu");
    return;
  }
  const { data } = await db().from("shorts").select("auto_errors").eq("id", shortId).single();
  const n = (data?.auto_errors ?? 0) + 1;
  await must(db().from("shorts").update({
    auto_errors: n, notes: `Otomatik hat hatası (${n}/${MAX_AUTO_ERRORS}): ${msg}`.slice(0, 1000),
    ...(n >= MAX_AUTO_ERRORS ? { status: "rejected" } : {}),
  }).eq("id", shortId), "short hata sayacı");
}

async function onShort(sh: { id: string; title: string }, channel: string, action: string, fn: () => Promise<string | void>): Promise<StepResult> {
  await announce(`[${channel}] ${action} — ${sh.title}`);
  try {
    const detail = (await fn()) || undefined;
    return { idle: false, action, detail: detail ?? sh.title, channel };
  } catch (e) {
    const msg = (e as Error).message.slice(0, 500);
    await bumpShortError(sh.id, `${action}: ${msg}`);
    return { idle: false, action, channel, error: msg };
  }
}

// Aynı gün için yazım denemesi: çağrı başına 3 short → gereken çağrı + 3 yedek (elenenlerin yerine)
const shortGenMaxRuns = (daily: number) => Math.ceil(daily / 3) + 3;

async function advanceStandaloneShorts(channels: Channel[]): Promise<StepResult | null> {
  const ids = channels.map((c) => c.id);
  const chName = (id: string | null) => channels.find((c) => c.id === id)?.name ?? "";

  // a) Taslaklar: kaynak doğrulama + risk
  const { data: drafts } = await db().from("shorts").select("id, title, channel_id").eq("kind", "standalone")
    .in("channel_id", ids).eq("status", "draft").lt("auto_errors", MAX_AUTO_ERRORS).order("for_date").order("created_at").limit(1);
  for (const sh of drafts ?? []) {
    return onShort(sh, chName(sh.channel_id), "Short doğrulanıyor", async () => {
      const r = await stepShortCheck(sh.id);
      return r.passed ? `geçti (risk: ${r.check.risk_level})` : `elendi: ${r.check.summary}`;
    });
  }

  // b) Doğrulanmışlar: SEO → ses → video → hazır
  const { data: verified } = await db().from("shorts").select("id, title, channel_id, seo, audio_path, for_date")
    .eq("kind", "standalone").in("channel_id", ids).eq("status", "verified").lt("auto_errors", MAX_AUTO_ERRORS)
    .order("for_date").order("created_at").limit(30);
  const profile = verified?.length ? await getVoiceProfile() : null;
  for (const sh of verified ?? []) {
    const ch = chName(sh.channel_id);
    if (!(sh.seo as { titles?: string[] })?.titles?.length) {
      return onShort(sh, ch, "Short SEO hazırlanıyor", async () => { await stepSeoShort(sh.id); });
    }
    if (!profile) continue; // ses profili yoksa metinler hazır bekler (Ayarlar → Ses profili)
    const job = async (kind: "voice" | "short") => {
      const { data } = await db().from("render_jobs").select("id, status, error").eq("kind", kind).eq("short_id", sh.id)
        .order("created_at", { ascending: false }).limit(1);
      return data?.[0] ?? null;
    };
    if (!sh.audio_path) {
      const vj = await job("voice");
      if (vj && (vj.status === "queued" || vj.status === "rendering")) continue;
      // Başarısız iş: hata sayacı artar (3'te short elenir), sonra yeniden kuyruğa girer
      if (vj?.status === "failed") {
        await bumpShortError(sh.id, `seslendirme: ${vj.error ?? "bilinmeyen hata"}`);
      }
      await announce(`[${ch}] Short seslendirme kuyruğa ekleniyor`);
      const { error } = await db().from("render_jobs").insert({ kind: "voice", short_id: sh.id });
      if (error && !/duplicate|unique/i.test(error.message)) throw new Error(error.message);
      await kickWorker();
      return { idle: false, action: "Short seslendirme kuyruğa eklendi", detail: sh.title, channel: ch };
    }
    const rj = await job("short");
    if (rj?.status === "failed") await bumpShortError(sh.id, `kurgu: ${rj.error ?? "bilinmeyen hata"}`);
    if (!rj || rj.status === "failed") {
      await announce(`[${ch}] Short kurgu kuyruğa ekleniyor`);
      const { error } = await db().from("render_jobs").insert({ kind: "short", short_id: sh.id });
      if (error && !/duplicate|unique/i.test(error.message)) throw new Error(error.message);
      await kickWorker();
      return { idle: false, action: "Short kurgu kuyruğa eklendi", detail: sh.title, channel: ch };
    }
    if (rj.status === "queued" || rj.status === "rendering") continue;
    await must(db().from("shorts").update({ status: "ready", notes: "Short hazır — indir ve yükle" }).eq("id", sh.id), "short hazır");
    return { idle: false, action: "Short hazır", detail: sh.title, channel: ch };
  }

  // c) Eksik günlük shortları yaz: bugün (saat 14'ten önce) ve yarın için
  const today = istanbulToday();
  const istHour = new Date(Date.now() + 3 * 3600e3).getUTCHours();
  const dates = [...(istHour < 14 ? [today] : []), addDays(today, 1)];
  for (const c of channels) {
    const st = (c.settings ?? {}) as Record<string, unknown>;
    const daily = Math.max(0, Math.min(Number(st.daily_shorts ?? 0), 15));
    if (!daily) continue;
    for (const d of dates) {
      const { count } = await db().from("shorts").select("id", { count: "exact", head: true })
        .eq("channel_id", c.id).eq("kind", "standalone").eq("for_date", d).neq("status", "rejected");
      const missing = daily - (count ?? 0);
      if (missing <= 0) continue;
      const runs = ((st.short_gen_runs ?? {}) as Record<string, number>);
      if ((runs[d] ?? 0) >= shortGenMaxRuns(daily)) continue;
      const lastTry = st.short_gen_try ? new Date(String(st.short_gen_try)).getTime() : 0;
      if (Date.now() - lastTry < 10 * 60e3) continue; // hata/ret döngüsüne karşı 10 dk ara
      // Yalnızca son 3 günün sayaçları kalsın
      const kept = Object.fromEntries(Object.entries(runs).filter(([k]) => k >= addDays(today, -2)));
      await setSetting(c, { short_gen_runs: { ...kept, [d]: (runs[d] ?? 0) + 1 }, short_gen_try: new Date().toISOString() });
      await announce(`[${c.name}] ${d} için ${missing} short yazılıyor`);
      try {
        const r = await stepShortSeries(c.id, d, Math.min(missing, 3)); // 300 sn sınırı: tek çağrıda en fazla 3
        return { idle: false, action: "Short serisi yazıldı", detail: `${d}: ${r.shorts.length} short`, channel: c.name };
      } catch (e) {
        return { idle: false, action: "Short serisi", channel: c.name, error: (e as Error).message.slice(0, 500) };
      }
    }
  }
  return null;
}

/* ───────────── v3: sessiz kanalların günlük üretimi ───────────── */

async function advanceProductions(channels: Channel[]): Promise<StepResult | null> {
  const now = new Date();
  const todayUtc = now.toISOString().slice(0, 10);
  const tomorrow = new Date(now.getTime() + 864e5).toISOString().slice(0, 10);
  // ABD akşamına kadar yayınlanabilsin diye bugün için ancak 16:00 UTC'ye kadar plan yapılır
  const dates = [...(now.getUTCHours() < 16 ? [todayUtc] : []), tomorrow];
  for (const c of channels) {
    const fmt = formatOf(c)!;
    const set = (c.settings ?? {}) as Record<string, unknown>;

    // Trend raporu haftada bir (YouTube Data API anahtarı varsa)
    if (youtubeDataConfigured()) {
      const lastTry = set.trend_try ? new Date(String(set.trend_try)).getTime() : 0;
      const format = fmt === "ambient" ? "long" : "short";
      if (Date.now() - lastTry > 6 * 3600e3 && trendStale(await latestTrend(c.id, format))) {
        await setSetting(c, { trend_try: new Date().toISOString() });
        await announce(`[${c.name}] YouTube trend analizi`);
        try { await stepTrend(c.id, format); return { idle: false, action: "Trend analizi yapıldı", channel: c.name }; }
        catch (e) { return { idle: false, action: "Trend analizi", channel: c.name, error: (e as Error).message.slice(0, 500) }; }
      }
    }

    const kind = fmt === "ambient" ? "ambient" : fmt === "blocky" ? "blocky_short" : fmt === "quran" ? "quran_short" : "text_short";
    const daily = fmt === "ambient"
      ? Math.max(0, Math.min(Number(set.daily_long ?? 1), 3))
      : Math.max(0, Math.min(Number(set.daily_shorts ?? 6), 20));
    if (!daily) continue;
    for (const d of dates) {
      const { count } = await db().from("productions").select("id", { count: "exact", head: true })
        .eq("channel_id", c.id).eq("kind", kind).eq("for_date", d).neq("status", "rejected");
      const missing = daily - (count ?? 0);
      if (missing <= 0) continue;
      const runs = (set.prod_runs ?? {}) as Record<string, number>;
      if ((runs[d] ?? 0) >= Math.ceil(daily / 4) + 3) continue;
      const lastTry = set.prod_try ? new Date(String(set.prod_try)).getTime() : 0;
      if (Date.now() - lastTry < 10 * 60e3) continue;
      const kept = Object.fromEntries(Object.entries(runs).filter(([k]) => k >= todayUtc));
      await setSetting(c, { prod_runs: { ...kept, [d]: (runs[d] ?? 0) + 1 }, prod_try: new Date().toISOString() });
      await announce(`[${c.name}] ${d} için ${missing} ${fmt === "ambient" ? "uzun video" : "short"} planlanıyor`);
      try {
        const r = fmt === "ambient"
          ? await stepAmbientPlan(c.id, d, Math.min(missing, 2))
          : fmt === "blocky" ? await stepBlockyShorts(c.id, d, Math.min(missing, 4))
          : fmt === "quran" ? await stepQuranShorts(c.id, d, Math.min(missing, 4))
          : await stepTextShorts(c.id, d, Math.min(missing, 4));
        await kickWorker();
        return { idle: false, action: fmt === "ambient" ? "Ambiyans videosu planlandı" : fmt === "blocky" ? "Blok animasyon shortları planlandı" : fmt === "quran" ? "Kuran shortları planlandı" : "Yazılı shortlar yazıldı",
          detail: `${d}: ${r.created.length}`, channel: c.name };
      } catch (e) {
        return { idle: false, action: "Üretim planı", channel: c.name, error: (e as Error).message.slice(0, 500) };
      }
    }
  }
  return null;
}

/* ───────────── kilit: aynı anda tek adım (panel + cron çakışmasın) ───────────── */

const LOCK_TTL_SEC = 310; // Vercel maxDuration 300 + pay

export async function tryLock(): Promise<boolean> {
  const { data, error } = await db().rpc("autopilot_lock", { ttl_seconds: LOCK_TTL_SEC });
  if (error) throw new Error(`kilit: ${error.message}`);
  return data === true;
}

/** Kilit alınmış olmalı. Tek adımı çalıştırır, sonucu günlüğe yazar ve kilidi bırakır. */
export async function runStepHoldingLock(): Promise<StepResult> {
  announce = async (label) => {
    await db().from("autopilot_state").update({ running: label, updated_at: new Date().toISOString() }).eq("id", 1);
  };
  let result: StepResult;
  try {
    result = await advanceOnce();
  } catch (e) {
    result = { idle: false, action: "Otomatik pilot", error: (e as Error).message.slice(0, 500) };
  }
  const un = await db().rpc("autopilot_unlock", { entry: { ...result, at: new Date().toISOString() } });
  if (un.error) console.error("[autopilot] kilit bırakılamadı (TTL sonunda kendiliğinden açılır):", un.error.message);
  return result;
}

export async function getState() {
  const { data } = await db().from("autopilot_state").select("*").eq("id", 1).single();
  const running = !!data?.locked_until && new Date(data.locked_until) > new Date();
  return { running, current: running ? data?.running ?? "Başlıyor…" : null, log: (data?.log ?? []) as (StepResult & { at: string })[] };
}

/** Süre bütçesi içinde art arda adım çalıştırır (cron için). */
export async function advanceFor(budgetMs: number) {
  const started = Date.now();
  const log: StepResult[] = [];
  const MAX_STEPS = 15;
  while (Date.now() - started < budgetMs && log.length < MAX_STEPS) {
    // Emniyet: aynı konuda aynı işlem art arda tekrarlanıyorsa (ilerleme yok) dur
    const [a, b] = log.slice(-2);
    if (a && b && a.topic_id && a.topic_id === b.topic_id && a.action === b.action && !a.error && !b.error) {
      log.push({ idle: true, action: `Döngü koruması: "${a.action}" tekrarlandı, durduruldu`, topic_id: a.topic_id });
      break;
    }
    if (!(await tryLock())) {
      log.push({ idle: true, action: "Başka bir adım çalışıyor, sonraki turda devam" });
      break;
    }
    const r = await runStepHoldingLock();
    log.push(r);
    if (r.idle) break;
  }
  return log;
}
