export type TopicStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "verified"
  | "scripted"
  | "ready"
  | "published";

export interface Channel {
  id: string;
  slug: string;
  name: string;
  niche: string;
  language: string;
  audience: string | null;
  tone: string | null;
  target_length_min: number;
  banned_topics: string[];
  preferred_sources: string[];
  settings: Record<string, unknown>;
}

export interface Source {
  title?: string;
  url: string;
}

export interface Topic {
  id: string;
  channel_id: string;
  title: string;
  angle: string | null;
  summary: string | null;
  why_now: string | null;
  score: number | null;
  sources: Source[];
  status: TopicStatus;
  notes: string | null;
  auto_errors?: number;
  checked_at?: string | null;
  created_at: string;
  updated_at?: string;
  ready_at?: string | null;
  publish_state?: "planned" | "uploaded" | null;
  remind_at?: string | null;
  uploaded_at?: string | null;
  script_id?: string | null;
}

export interface Claim {
  id: string;
  topic_id: string;
  claim: string;
  verdict: "verified" | "disputed" | "false" | "unverifiable";
  confidence: number | null;
  evidence: string | null;
  sources: Source[];
}

export interface Script {
  id: string;
  topic_id: string;
  version: number;
  title: string;
  hook: string | null;
  sections: { heading: string; text: string; visual_notes?: string }[];
  full_text: string;
  word_count: number | null;
  est_duration_sec: number | null;
  status: string;
  created_at: string;
}

export interface ScriptExtras {
  visual_plan: { index: number; queries: string[]; on_screen_text?: string; mood?: string }[];
  seo: Seo | Record<string, never>;
  risk: Risk | Record<string, never>;
  channel_id: string;
}
export type FullScript = Script & ScriptExtras;

export interface Seo {
  titles: string[];
  description: string;
  tags: string[];
  hashtags: string[];
  chapters?: { time: string; label: string }[];
  thumbnail_text?: string;
}

export interface Risk {
  risk_level: "low" | "medium" | "high";
  monetization_ok: boolean;
  summary?: string;
  issues: { type: string; severity: string; where?: string; excerpt?: string; fix?: string }[];
}

export type ShortStatus = "draft" | "approved" | "rejected" | "verified" | "ready" | "uploaded";

export interface SourceRef {
  label?: string;
  collection?: string;
  number?: string;
  narrator?: string;
  url?: string;
}

export interface Short {
  id: string;
  script_id: string | null;
  topic_id: string | null;
  channel_id: string | null;
  kind: "derived" | "standalone";
  series: string | null;
  occasion: string | null;
  for_date: string | null;
  source_ref: SourceRef;
  entities: string[];
  mood: string | null;
  checks: Record<string, unknown>;
  notes: string | null;
  auto_errors: number;
  ready_at: string | null;
  uploaded_at: string | null;
  on_screen_text?: string | null;
  created_at?: string;
  title: string;
  hook: string | null;
  text: string;
  duration_sec: number | null;
  status: ShortStatus | string;
  audio_path: string | null;
  audio_source: "recorded" | "tts" | "clone" | null;
  seo: Seo | Record<string, never>;
  broll_queries: string[];
}

export interface VoiceTake {
  id: string;
  script_id: string;
  section_index: number;
  audio_path: string;
  source: "recorded" | "tts" | "clone";
  duration_sec: number | null;
}

export interface RenderJob {
  id: string;
  kind: "long" | "short" | "voice";
  script_id: string | null;
  short_id: string | null;
  status: "queued" | "rendering" | "done" | "failed";
  video_path: string | null;
  thumbnail_path: string | null;
  duration_sec: number | null;
  error: string | null;
  created_at: string;
}

export interface ShortSeries {
  key: string;
  label: string;
  brief?: string;
  weight?: number;
}

export interface TrendInsights {
  summary?: string;
  winning_topics?: { topic: string; why?: string; examples?: string[] }[];
  title_patterns?: string[];
  hooks?: string[];
  thumbnail_words?: string[];
  ideal_length_min?: string;
  ideal_length_sec?: string;
  keywords?: string[];
  avoid?: string[];
  content_ideas?: { title: string; angle?: string }[];
}

export interface TrendReport {
  id: string;
  channel_id: string;
  format: "long" | "short";
  queries: string[];
  videos: { id: string; title: string; channel: string; views: number; views_per_day: number; duration_sec: number; published_at: string }[];
  insights: TrendInsights;
  created_at: string;
}
