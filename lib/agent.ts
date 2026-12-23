import "server-only";
import Anthropic from "@anthropic-ai/sdk";
import { promises as fs } from "fs";
import path from "path";
import { z } from "zod";
import type { Channel } from "./types";
import { db } from "./supabase";
import { geminiGenerate } from "./gemini";
import type { Recency } from "./websearch";
import { groqConfigured, groqGenerate } from "./openai-compat";

export type AgentName =
  | "research" | "verify" | "script" | "shorts" | "seo" | "risk" | "visuals" | "editor" | "pronounce"
  | "trend" | "short_series" | "short_check"
  | "ambient" | "text_shorts" | "blocky_shorts" | "quran_shorts";

// Sağlayıcı: LLM_PROVIDER=gemini|anthropic. Boşsa hangi anahtar varsa o (önce Anthropic).
let _anthropic: Anthropic | null = null;
const anthropic = () => (_anthropic ??= new Anthropic());
type Provider = "anthropic" | "gemini" | "groq";

/** Sağlayıcı zinciri: LLM_PROVIDER birinci sırada, anahtarı olan diğerleri yedek. */
export function providerChain(): Provider[] {
  const have: Provider[] = [];
  if (process.env.ANTHROPIC_API_KEY) have.push("anthropic");
  if (process.env.GEMINI_API_KEY) have.push("gemini");
  if (groqConfigured()) have.push("groq");
  if (!have.length) throw new Error("Hiç yapay zekâ anahtarı yok (GEMINI_API_KEY / GROQ_API_KEY / ANTHROPIC_API_KEY)");
  const first = process.env.LLM_PROVIDER as Provider | undefined;
  return first && have.includes(first) ? [first, ...have.filter((p) => p !== first)] : have;
}

export function llmProvider(): "anthropic" | "gemini" {
  const p = process.env.LLM_PROVIDER;
  if (p === "gemini" || p === "anthropic") return p;
  if (process.env.ANTHROPIC_API_KEY) return "anthropic";
  if (process.env.GEMINI_API_KEY) return "gemini";
  throw new Error("Ne ANTHROPIC_API_KEY ne GEMINI_API_KEY tanımlı");
}
const MODEL = process.env.ANTHROPIC_MODEL || "claude-sonnet-5-5";
const MAX_SEARCHES = Number(process.env.WEB_SEARCH_MAX_USES || 8);
const MAX_CONTINUATIONS = 5; // pause_turn için

/* ───────────── Prompt dosyaları ───────────── */

async function loadPrompt(agent: AgentName): Promise<string> {
  const file = path.join(process.cwd(), "prompts", `${agent}.md`);
  return fs.readFile(file, "utf8");
}

/** {{channel.name}}, {{input.topic_title}} gibi yer tutucuları doldurur. */
function fillTemplate(tpl: string, vars: Record<string, unknown>): string {
  return tpl.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, key: string) => {
    const val = key.split(".").reduce<unknown>(
      (o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined),
      vars
    );
    if (val === undefined || val === null) return "";
    if (Array.isArray(val)) return val.join(", ");
    if (typeof val === "object") return JSON.stringify(val, null, 2);
    return String(val);
  });
}

/** Veritabanından gelen kanal ayarlarını prompt'a eklenecek bloğa çevirir. */
function channelBlock(c: Channel): string {
  return [
    `Kanal: ${c.name} (${c.slug})`,
    `Niş: ${c.niche}`,
    `Dil: ${c.language}`,
    c.audience && `Hedef kitle: ${c.audience}`,
    c.tone && `Ton: ${c.tone}`,
    `Uzun video hedef süresi: ${c.target_length_min} dk`,
    c.banned_topics.length && `Yasak konular: ${c.banned_topics.join(", ")}`,
    c.preferred_sources.length && `Öncelikli kaynaklar: ${c.preferred_sources.join(", ")}`,
    // settings'teki iç alanlar (last_research_at, voice_id, kota vb.) prompta girmez; sadece kanal talimatı
    isEvergreen(c) && "Kanal modu: zamansız (evergreen) içerik — güncel habere bağlı olmak zorunda değil",
    typeof (c.settings as Record<string, unknown>)?.guidance === "string" &&
      `Kanal talimatı (mutlaka uy): ${(c.settings as Record<string, unknown>).guidance}`,
  ]
    .filter(Boolean)
    .join("\n");
}

export const isEvergreen = (c: Channel): boolean => (c.settings as Record<string, unknown>)?.evergreen === true;

/** Güncellik kuralı: haber kanallarında 7 gün; zamansız kanallarda konu eski olabilir ama bilgi güncel ve doğru olmalı. */
function recencyRule(c: Channel, today: string): string {
  return isEvergreen(c)
    ? `Bu kanal ZAMANSIZ içerik üretir: konunun yakın tarihli bir habere dayanması GEREKMEZ (tarihî olay, hadis, kıssa, gizem olabilir). ` +
      `Ama tarihî tarihler, isimler ve sayılar kaynaklarla doğrulanmış olmalı. Girdide yaklaşan özel gün ya da yıldönümü varsa ` +
      `(ör. kandil, Cuma, bir olayın yıldönümü) ona bağlanan konu güncellik puanı alır. Bugün ${today}.`
    : `Bugün ${today}. Haber/spor/gündem konusunun dayandığı olay bugünden en fazla 7 gün önce olmalı ` +
      `(dizi-film ve gizem/tarih kanallarında yeni çıkış, keşif ya da yıldönümü için en fazla 30 gün). ` +
      `Geçen yılın aynı dönemindeki haber güncel DEĞİLDİR; tarihi belirsiz konuyu önerme.`;
}

/* ───────────── JSON çıkarma ───────────── */

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1] : text;
  const start = candidate.search(/[[{]/);
  const end = Math.max(candidate.lastIndexOf("}"), candidate.lastIndexOf("]"));
  if (start === -1 || end === -1) throw new Error("Ajan çıktısında JSON bulunamadı");
  return JSON.parse(candidate.slice(start, end + 1));
}

/** Son web_search sonucundan SONRA gelen metin blokları = nihai cevap. */
function finalText(content: Anthropic.ContentBlock[]): string {
  let lastToolIdx = -1;
  content.forEach((b, i) => {
    if (b.type === "web_search_tool_result" || b.type === "server_tool_use") lastToolIdx = i;
  });
  return content
    .slice(lastToolIdx + 1)
    .filter((b): b is Anthropic.TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

/** Web aramasında görülen URL'leri toplar (kaynak listesi için yedek). */
function searchedUrls(content: Anthropic.ContentBlock[]): { title: string; url: string }[] {
  const out: { title: string; url: string }[] = [];
  for (const b of content) {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      for (const r of b.content) out.push({ title: r.title, url: r.url });
    }
  }
  return out;
}

/* ───────────── Ana çalıştırıcı ───────────── */

export interface RunAgentOptions<S extends z.ZodTypeAny> {
  agent: AgentName;
  channel: Channel;
  input: Record<string, unknown>;
  schema: S;
  maxTokens?: number;
  webSearch?: boolean;
  topicId?: string;
  shortId?: string;
  /** Aramalarda zorunlu tarih üst sınırı; verilmezse araştırma ajanı için kanal ayarı (search_recency) ya da "week" */
  searchRecency?: Recency | null;
}

export interface AgentResult<T> {
  data: T;
  searched: { title: string; url: string }[];
  usage: { input_tokens: number; output_tokens: number; web_searches: number; model?: string };
}

export async function runAgent<S extends z.ZodTypeAny>(opts: RunAgentOptions<S>): Promise<AgentResult<z.infer<S>>> {
  const started = Date.now();
  try {
    const res = await runAgentInner(opts);
    await logRun(opts, true, res.usage, null, started);
    return res;
  } catch (e) {
    await logRun(opts, false, {}, (e as Error).message, started);
    throw e;
  }
}

async function logRun<S extends z.ZodTypeAny>(
  opts: RunAgentOptions<S>, ok: boolean, usage: object, error: string | null, started: number
) {
  try {
    await db().from("agent_runs").insert({
      agent: opts.agent, topic_id: opts.topicId ?? null, short_id: opts.shortId ?? null, ok, usage,
      error: error?.slice(0, 4000) ?? null, duration_ms: Date.now() - started,
    });
  } catch { /* log hatası akışı bozmasın */ }
}

async function runAgentInner<S extends z.ZodTypeAny>(opts: RunAgentOptions<S>): Promise<AgentResult<z.infer<S>>> {
  const { agent, channel, input, schema, maxTokens = 8000, webSearch = true } = opts;
  // Araştırma eski haberi güncel sanmasın: aramalar varsayılan olarak son 1 haftayla sınırlı
  const settingRecency = (channel.settings as Record<string, unknown> | undefined)?.search_recency as Recency | "any" | undefined;
  const searchRecency: Recency | null = opts.searchRecency !== undefined ? opts.searchRecency
    : agent === "research" ? (settingRecency === "any" ? null : settingRecency ?? "week") : null;

  const template = await loadPrompt(agent);
  const system = fillTemplate(template, {
    channel: { ...channel, block: channelBlock(channel), recency_rule: recencyRule(channel, new Date().toISOString().slice(0, 10)) },
    today: new Date().toISOString().slice(0, 10),
  });

  const userText =
    "Girdi (JSON):\n```json\n" +
    JSON.stringify(input, null, 2) +
    "\n```\nSadece istenen şemaya uyan JSON döndür.";

  const deadline = Date.now() + 250_000; // Vercel 300 sn sınırının altında kal
  const errors: string[] = [];

  for (const provider of providerChain()) {
    const left = deadline - Date.now();
    if (errors.length && left < 50_000) break; // yedeğe geçecek vakit yok
    try {
      const call = { system, user: userText, maxTokens, webSearch, deadline, searchRecency };
      const r =
        provider === "gemini" ? await geminiGenerate(call)
        : provider === "groq" ? await groqGenerate(call)
        : await runAnthropic(system, userText, maxTokens, webSearch, agent);

      let parsed: unknown;
      try {
        parsed = extractJson(r.text);
      } catch (e) {
        throw new Error(`JSON parse hatası — ${(e as Error).message}: ${r.text.slice(0, 300)}`);
      }
      const result = schema.safeParse(parsed);
      if (!result.success) throw new Error(`şema doğrulama hatası — ${result.error.message.slice(0, 400)}`);

      return {
        data: result.data,
        searched: r.searched,
        usage: { ...(r.usage as AgentResult<unknown>["usage"]), ...(errors.length ? { fallback_from: errors.length } : {}) },
      };
    } catch (e) {
      errors.push(`[${provider}] ${(e as Error).message.slice(0, 500)}`);
    }
  }
  throw new Error(`${agent}: tüm sağlayıcılar başarısız\n${errors.join("\n")}`);
}

async function runAnthropic(system: string, userText: string, maxTokens: number, webSearch: boolean, agent: string) {
  const messages: Anthropic.MessageParam[] = [{ role: "user", content: userText }];

  const tools = webSearch
    ? ([{ type: "web_search_20250305", name: "web_search", max_uses: MAX_SEARCHES }] as unknown as Anthropic.Tool[])
    : undefined;

  const allContent: Anthropic.ContentBlock[] = [];
  const usage = { input_tokens: 0, output_tokens: 0, web_searches: 0 };

  for (let i = 0; i <= MAX_CONTINUATIONS; i++) {
    const res = await anthropic().messages.create({
      model: MODEL,
      max_tokens: maxTokens,
      system,
      messages,
      ...(tools ? { tools } : {}),
    });

    allContent.push(...res.content);
    usage.input_tokens += res.usage.input_tokens;
    usage.output_tokens += res.usage.output_tokens;
    usage.web_searches += res.usage.server_tool_use?.web_search_requests ?? 0;

    if (res.stop_reason === "pause_turn") {
      // Uzun süren aramalar: cevabı aynen geri gönderip devam ettir
      messages.push({ role: "assistant", content: res.content });
      continue;
    }
    if (res.stop_reason === "max_tokens") {
      throw new Error(`${agent}: max_tokens sınırına takıldı, maxTokens'ı artırın`);
    }
    break;
  }

  return { text: finalText(allContent), searched: searchedUrls(allContent), usage: { ...usage, model: MODEL } };
}
