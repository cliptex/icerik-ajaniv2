import "server-only";

/**
 * YouTube Data API v3 (yalnızca okuma, API anahtarıyla — OAuth gerekmez).
 * Env: YOUTUBE_API_KEY (Google Cloud → APIs & Services → YouTube Data API v3 → Credentials → API key)
 * Kota: günde 10.000 birim. search.list = 100, videos.list = 1 birim.
 */

export interface TrendVideo {
  id: string;
  title: string;
  channel: string;
  views: number;
  likes: number;
  comments: number;
  views_per_day: number;
  duration_sec: number;
  published_at: string;
  tags: string[];
  description: string;
}

const API = "https://www.googleapis.com/youtube/v3";

export function youtubeDataConfigured(): boolean {
  return Boolean(process.env.YOUTUBE_API_KEY);
}

async function get<T>(path: string, params: Record<string, string>): Promise<T> {
  const key = process.env.YOUTUBE_API_KEY;
  if (!key) throw new Error("YOUTUBE_API_KEY tanımlı değil");
  const res = await fetch(`${API}/${path}?${new URLSearchParams({ ...params, key })}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`YouTube ${path} ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

/** ISO 8601 süre (PT1H2M3S) → saniye */
export function isoDuration(s: string): number {
  const m = s.match(/P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
  if (!m) return 0;
  const [, d, h, mi, se] = m.map((x) => Number(x ?? 0));
  return d * 86400 + h * 3600 + mi * 60 + se;
}

type Duration = "short" | "medium" | "long";

async function searchIds(q: string, duration: Duration, publishedAfter: string): Promise<string[]> {
  const r = await get<{ items?: { id?: { videoId?: string } }[] }>("search", {
    part: "id", type: "video", q, order: "viewCount", maxResults: "25",
    regionCode: "TR", relevanceLanguage: "tr", videoDuration: duration, publishedAfter,
  });
  return (r.items ?? []).map((i) => i.id?.videoId).filter((x): x is string => Boolean(x));
}

interface VideoItem {
  id: string;
  snippet: { title: string; channelTitle: string; publishedAt: string; tags?: string[]; description?: string; defaultAudioLanguage?: string };
  statistics: { viewCount?: string; likeCount?: string; commentCount?: string };
  contentDetails: { duration: string };
}

async function details(ids: string[]): Promise<TrendVideo[]> {
  const out: TrendVideo[] = [];
  for (let i = 0; i < ids.length; i += 50) {
    const r = await get<{ items?: VideoItem[] }>("videos", { part: "snippet,statistics,contentDetails", id: ids.slice(i, i + 50).join(",") });
    for (const v of r.items ?? []) {
      const views = Number(v.statistics.viewCount ?? 0);
      const ageDays = Math.max(1, (Date.now() - new Date(v.snippet.publishedAt).getTime()) / 86400e3);
      out.push({
        id: v.id,
        title: v.snippet.title,
        channel: v.snippet.channelTitle,
        views,
        likes: Number(v.statistics.likeCount ?? 0),
        comments: Number(v.statistics.commentCount ?? 0),
        views_per_day: Math.round(views / ageDays),
        duration_sec: isoDuration(v.contentDetails.duration),
        published_at: v.snippet.publishedAt,
        tags: (v.snippet.tags ?? []).slice(0, 12),
        description: (v.snippet.description ?? "").slice(0, 240),
      });
    }
  }
  return out;
}

/**
 * Sorgular için son dönemde en çok izlenen Türkçe videolar.
 * long: 4 dk ve üstü (son 180 gün), short: 3 dk ve altı (son 60 gün). Günlük izlenme hızına göre sıralı.
 */
export async function topVideos(queries: string[], format: "long" | "short", limit = 40): Promise<TrendVideo[]> {
  const days = format === "long" ? 180 : 60;
  const after = new Date(Date.now() - days * 86400e3).toISOString();
  const durations: Duration[] = format === "long" ? ["medium", "long"] : ["short"];
  const ids = new Set<string>();
  for (const q of queries.slice(0, 6)) {
    for (const d of durations) for (const id of await searchIds(q, d, after)) ids.add(id);
  }
  const vids = await details([...ids]);
  return vids
    .filter((v) => (format === "short" ? v.duration_sec > 0 && v.duration_sec <= 180 : v.duration_sec >= 240))
    .sort((a, b) => b.views_per_day - a.views_per_day)
    .slice(0, limit);
}
