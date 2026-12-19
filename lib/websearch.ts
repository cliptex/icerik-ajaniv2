import "server-only";

/**
 * Sağlayıcıdan bağımsız web araması (Tavily). Ücretsiz plan: 1.000 kredi/ay, kart gerekmez.
 * Env: TAVILY_API_KEY (app.tavily.com)
 */
export interface SearchHit {
  title: string;
  url: string;
  content: string;
  published_date?: string;
}

export function searchConfigured() {
  return Boolean(process.env.TAVILY_API_KEY);
}

export type Recency = "day" | "week" | "month" | "year";
export const RECENCY_VALUES = ["day", "week", "month", "year", "any"] as const;

/** Sorgu + isteğe bağlı tarih sınırı. "day/week/month" haber modunda arar (yayın tarihi döner). */
export async function webSearch(query: string, maxResults = 5, recency?: Recency | "any" | null): Promise<SearchHit[]> {
  const key = process.env.TAVILY_API_KEY;
  if (!key) throw new Error("TAVILY_API_KEY tanımlı değil (app.tavily.com → ücretsiz anahtar)");
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      query,
      search_depth: "basic", // 1 kredi
      max_results: maxResults,
      include_answer: false,
      ...(recency && recency !== "any" ? { time_range: recency } : {}),
      ...(recency === "day" || recency === "week" || recency === "month" ? { topic: "news" } : {}),
    }),
  });
  if (!res.ok) throw new Error(`Tavily ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = (await res.json()) as { results?: SearchHit[] };
  return (json.results ?? []).map((r) => ({
    title: r.title,
    url: r.url,
    content: (r.content ?? "").slice(0, 1200),
    published_date: r.published_date,
  }));
}

/** Modelin istediği tarih sınırıyla ajanın varsayılanını birleştirir: varsayılan zorunlu üst sınırdır. */
export function effectiveRecency(asked: unknown, floor?: Recency | null): Recency | "any" | null {
  const order = ["day", "week", "month", "year", "any"];
  const a = typeof asked === "string" && order.includes(asked) ? asked : null;
  if (!floor) return (a as Recency | "any" | null) ?? null;
  if (!a) return floor;
  return (order.indexOf(a) <= order.indexOf(floor) ? a : floor) as Recency;
}
