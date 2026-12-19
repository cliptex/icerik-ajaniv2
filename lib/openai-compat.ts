import "server-only";
import { effectiveRecency, webSearch } from "./websearch";
import type { LlmCall, LlmResult } from "./gemini";

/**
 * OpenAI uyumlu sağlayıcılar (Groq ücretsiz katman). Web araması Tavily fonksiyonu ile.
 * Env: GROQ_API_KEY (console.groq.com, kart gerekmez), GROQ_MODEL (varsayılan openai/gpt-oss-120b)
 */
const MAX_SEARCHES = Number(process.env.WEB_SEARCH_MAX_USES || 8);

type Msg =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };
type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };

const TOOLS = [
  {
    type: "function",
    function: {
      name: "web_search",
      description: "İnternette güncel bilgi arar. Kısa, net sorgu kullan. Sonuç: başlık, url, içerik özeti, tarih.",
      parameters: {
        type: "object",
properties: {
          query: { type: "string", description: "Arama sorgusu" },
          recency: {
            type: "string",
            enum: ["day", "week", "month", "year", "any"],
            description: "Sonuçların en fazla ne kadar eski olabileceği. Güncel haber/maç/transfer için 'week' ya da 'day'; tarihi ya da kalıcı bilgi için 'any'.",
          },
        },
        required: ["query"],
      },
    },
  },
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function groqConfigured() {
  return Boolean(process.env.GROQ_API_KEY);
}

export async function groqGenerate(c: LlmCall): Promise<LlmResult> {
  const key = process.env.GROQ_API_KEY;
  if (!key) throw new Error("GROQ_API_KEY tanımlı değil");
  const model = process.env.GROQ_MODEL || "openai/gpt-oss-120b";
  const deadline = c.deadline ?? Date.now() + 240_000;

  const messages: Msg[] = [
    { role: "system", content: c.system },
    { role: "user", content: c.user },
  ];
  const searched: { title: string; url: string }[] = [];
  const usage = { input_tokens: 0, output_tokens: 0, web_searches: 0, model: `groq:${model}` };

  for (let turn = 0; turn <= MAX_SEARCHES + 1; turn++) {
    const timeLow = deadline - Date.now() < 60_000;
    const useTools = c.webSearch && !timeLow && usage.web_searches < MAX_SEARCHES;

    let json: {
      choices?: { message: { content: string | null; tool_calls?: ToolCall[] }; finish_reason: string }[];
      usage?: { prompt_tokens: number; completion_tokens: number };
      error?: { message: string };
    } = {};
    let status = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
        body: JSON.stringify({
          model,
          messages,
          max_tokens: Math.min(Math.max(c.maxTokens, 4096), 16000),
          temperature: 0.7,
          ...(useTools ? { tools: TOOLS, tool_choice: "auto" } : {}),
        }),
        signal: AbortSignal.timeout(Math.max(10_000, Math.min(90_000, deadline - Date.now()))),
      }).catch((e: Error) => ({ status: 504, headers: new Headers(), json: async () => ({ error: { message: e.message } }) }) as unknown as Response);
      status = res.status;
      json = await res.json().catch(() => ({}));
      if (status === 429 || status === 503) {
        // Groq ücretsiz katman dakikalık token sınırı → retry-after kadar bekle
        const ra = Number(res.headers.get("retry-after") || 0) * 1000 || 10_000 * (attempt + 1);
        if (Date.now() + ra + 30_000 < deadline) { await sleep(Math.min(ra, 60_000)); continue; }
      }
      break;
    }
    if (status !== 200) {
      const e = new Error(`Groq (${model}) hatası ${status}: ${(json.error?.message ?? "").slice(0, 300)}`) as Error & { status?: number };
      e.status = status;
      throw e;
    }

    usage.input_tokens += json.usage?.prompt_tokens ?? 0;
    usage.output_tokens += json.usage?.completion_tokens ?? 0;
    const choice = json.choices?.[0];
    if (!choice) throw new Error("Groq boş yanıt döndü");
    const calls = choice.message.tool_calls ?? [];

    if (!calls.length) {
      if (choice.finish_reason === "length") throw new Error("Groq çıktı sınırına takıldı");
      return { text: choice.message.content ?? "", searched, usage };
    }

    messages.push({ role: "assistant", content: choice.message.content ?? null, tool_calls: calls });
    for (const call of calls) {
      let content: string;
      if (usage.web_searches >= MAX_SEARCHES) {
        content = JSON.stringify({ error: "Arama hakkı doldu, elindeki bilgiyle cevabı yaz." });
      } else {
        usage.web_searches++;
        try {
          const args = JSON.parse(call.function.arguments || "{}");
          const q = String(args.query ?? "").slice(0, 300);
          // Groq'un dakikalık token sınırı dar → sonuç özetlerini kısa tut
          const hits = (await webSearch(q, 4, effectiveRecency(args.recency, c.searchRecency))).map((h) => ({ ...h, content: h.content.slice(0, 600) }));
          hits.forEach((h) => searched.push({ title: h.title, url: h.url }));
          content = JSON.stringify({ results: hits });
        } catch (e) {
          content = JSON.stringify({ error: (e as Error).message });
        }
      }
      messages.push({ role: "tool", tool_call_id: call.id, content });
    }
  }
  throw new Error("Groq arama döngüsü sonlanmadı");
}
