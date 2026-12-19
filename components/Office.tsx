"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api } from "./api";
import { ago, cleanText } from "./ui";

/* ───────────────────────── veri ───────────────────────── */

type AgentApi = {
  key: string; name: string; job: string;
  working: string | null;
  last: { min: number | null; ok: boolean; topic: string | null; error: string | null } | null;
  today: number; errors: number;
};
type MediaApi = {
  workers: { n: number; status: string; checked_min: number | null }[];
  rendering: { kind: string; topic: string | null; min: number | null }[];
  queued: { voice: number; long: number; short: number };
  done24h: { long: number; short: number };
  tts: { line: string; min: number | null } | null;
};
export type Activity = { running: boolean; current: string | null; agents: AgentApi[]; media: MediaApi };

type Screen = "search" | "cards" | "check" | "doc" | "phone" | "tags" | "shield" | "film" | "wave" | "timeline";
type Hair = "short" | "long" | "bun" | "cap" | "curly" | "buzz";
interface Look { skin: string; hair: string; hairStyle: Hair; shirt: string; pants: string }
interface Member { key: string; name: string; role: string; screen: Screen; look: Look }

/** Ofis kadrosu: 12 yapay zekâ ajanı + Kaggle'daki ses stüdyosu ve kurgu masası. */
const TEAM: Member[] = [
  { key: "research", name: "Araştırmacı", role: "Güncel konu adaylarını bulur", screen: "search", look: { skin: "#f1c7a3", hair: "#2b1d14", hairStyle: "short", shirt: "#5d8bff", pants: "#2a3145" } },
  { key: "editor", name: "Editör", role: "Günün konusunu seçer", screen: "cards", look: { skin: "#c98e65", hair: "#111", hairStyle: "bun", shirt: "#8b6cff", pants: "#262b3d" } },
  { key: "verify", name: "Doğrulayıcı", role: "İddiaları kaynakla kontrol eder", screen: "check", look: { skin: "#e8b48c", hair: "#6b4426", hairStyle: "long", shirt: "#34d399", pants: "#253041" } },
  { key: "script", name: "Senarist", role: "Uzun video metnini yazar", screen: "doc", look: { skin: "#8d5a3b", hair: "#0d0d0d", hairStyle: "curly", shirt: "#f5b544", pants: "#2a2f40" } },
  { key: "shorts", name: "Short yazarı", role: "Dikey kısa videoyu kurgular", screen: "phone", look: { skin: "#f3d0b0", hair: "#c9542b", hairStyle: "long", shirt: "#fb7185", pants: "#2b2f42" } },
  { key: "seo", name: "SEO uzmanı", role: "Başlık, açıklama, kapak yazısı", screen: "tags", look: { skin: "#d9a074", hair: "#1c1c1c", hairStyle: "cap", shirt: "#38bdf8", pants: "#222838" } },
  { key: "risk", name: "Risk denetçisi", role: "Telif ve politika riskine bakar", screen: "shield", look: { skin: "#b77b52", hair: "#3a3a3a", hairStyle: "buzz", shirt: "#94a3b8", pants: "#1f2433" } },
  { key: "visuals", name: "Görsel yönetmen", role: "Sahne ve fotoğraf planı", screen: "film", look: { skin: "#f0c39b", hair: "#e3c16f", hairStyle: "short", shirt: "#c084fc", pants: "#272c3e" } },
  { key: "pronounce", name: "Diksiyon koçu", role: "Yabancı isimlerin okunuşu", screen: "wave", look: { skin: "#e2a880", hair: "#4a2f1d", hairStyle: "bun", shirt: "#2ee6c5", pants: "#232a3b" } },
  { key: "trend", name: "Trend analisti", role: "En çok izlenenleri inceler", screen: "search", look: { skin: "#d8a47c", hair: "#2a1a10", hairStyle: "buzz", shirt: "#22c55e", pants: "#232a3b" } },
  { key: "short_series", name: "Seri yazarı", role: "Günlük shortları yazar", screen: "phone", look: { skin: "#f2c9a5", hair: "#151515", hairStyle: "long", shirt: "#a78bfa", pants: "#262b3d" } },
  { key: "short_check", name: "Short denetçisi", role: "Hadis ve bilgiyi kaynakla doğrular", screen: "check", look: { skin: "#9c6644", hair: "#0f0f0f", hairStyle: "cap", shirt: "#14b8a6", pants: "#1f2433" } },
  { key: "voice", name: "Ses stüdyosu", role: "Senin sesinle seslendirir", screen: "wave", look: { skin: "#a86b45", hair: "#121212", hairStyle: "short", shirt: "#ef4444", pants: "#1f2433" } },
  { key: "render", name: "Kurgu masası", role: "Video, short ve kapak üretir", screen: "timeline", look: { skin: "#f5cfae", hair: "#2d2d2d", hairStyle: "curly", shirt: "#fbbf24", pants: "#262b3a" } },
];

type Idle = "sleep" | "nap" | "gym" | "game" | "coffee" | "read" | "ball" | "stretch";
const IDLE_LABEL: Record<Idle, string> = {
  sleep: "Masasında uyukluyor", nap: "Kanepede şekerleme yapıyor", gym: "Spor yapıyor", game: "Oyun oynuyor",
  coffee: "Kahve molasında", read: "Kitap okuyor", ball: "Top sektiriyor", stretch: "Esneme hareketleri yapıyor",
};
const DAY: Idle[] = ["gym", "game", "coffee", "read", "ball", "stretch", "nap", "sleep"];
const NIGHT: Idle[] = ["sleep", "game", "nap", "read", "coffee", "sleep", "stretch", "nap", "ball"];

/** Boştaki ajanın ne yaptığı: 20 dakikada bir değişir, herkes farklı şey yapar. */
function idleFor(key: string, idx: number, now: number): Idle {
  const hour = (new Date(now).getUTCHours() + 3) % 24; // İstanbul
  const pool = hour >= 1 && hour < 7 ? NIGHT : DAY;
  const slot = Math.floor(now / (20 * 60e3));
  // Komşu masalar farklı şey yapsın: sıra kaydırmalı, her 20 dakikada döner
  return pool[(idx * 3 + slot + key.length) % pool.length];
}

/* ───────────────────────── çizim: ortak ───────────────────────── */

const shade = (hex: string, k: number) => {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number) => Math.max(0, Math.min(255, Math.round(v * k)));
  return `rgb(${f(n >> 16)},${f((n >> 8) & 255)},${f(n & 255)})`;
};

function HairShape({ x, y, look }: { x: number; y: number; look: Look }) {
  const c = look.hair;
  switch (look.hairStyle) {
    case "long":
      return <g fill={c}><path d={`M${x - 7.5} ${y + 1} a7.5 7.5 0 0 1 15 -1 l-3 -1 a6 6 0 0 0 -9 3 z`} /><rect x={x - 8} y={y - 2} width={5} height={15} rx={2.5} /></g>;
    case "bun":
      return <g fill={c}><path d={`M${x - 7.4} ${y + 1} a7.4 7.4 0 0 1 14.6 -2 c-4 -2 -9 -1 -11 3 z`} /><circle cx={x - 6} cy={y - 6} r={3.4} /></g>;
    case "cap":
      return <g><path d={`M${x - 7.4} ${y - 0.5} a7.4 7.4 0 0 1 14.8 0 z`} fill={shade(look.shirt, 0.75)} /><rect x={x + 2} y={y - 1.6} width={9} height={2.4} rx={1.2} fill={shade(look.shirt, 0.6)} /></g>;
    case "curly":
      return <g fill={c}>{[-6, -3, 0, 3, 6].map((d, i) => <circle key={i} cx={x + d} cy={y - 4 + Math.abs(d) * 0.45} r={3.4} />)}<circle cx={x - 6.5} cy={y + 1} r={2.8} /></g>;
    case "buzz":
      return <path d={`M${x - 7.2} ${y} a7.2 7.2 0 0 1 14.4 -1 c-5 -1.6 -10 -1 -14.4 1 z`} fill={c} opacity={0.85} />;
    default:
      return <path d={`M${x - 7.4} ${y + 1} a7.4 7.4 0 0 1 14.8 -1.5 c-3 -1 -7 -1.4 -10 0.6 c-1.6 1 -3 2 -4.8 0.9 z`} fill={c} />;
  }
}

function Head({ x, y, look, closed }: { x: number; y: number; look: Look; closed?: boolean }) {
  return (
    <g>
      <rect x={x - 2.5} y={y + 5} width={5} height={4} fill={shade(look.skin, 0.88)} />
      <circle cx={x} cy={y} r={7} fill={look.skin} />
      <circle cx={x - 1.8} cy={y + 1} r={1.6} fill={shade(look.skin, 0.85)} />
      {closed
        ? <path d={`M${x + 2.6} ${y - 0.4} q1.4 1.2 2.8 0`} stroke="#1a1a1a" strokeWidth={0.9} fill="none" strokeLinecap="round" />
        : <circle cx={x + 4} cy={y - 0.6} r={0.95} fill="#151515" />}
      <path d={`M${x + 4.5} ${y + 3} q-1 0.9 -2.2 0.4`} stroke={shade(look.skin, 0.6)} strokeWidth={0.8} fill="none" strokeLinecap="round" />
      <HairShape x={x} y={y - 1} look={look} />
    </g>
  );
}

/** Ayakta duran kişi (sağa bakar). Ayak hizası y=98, gövde ekseni x. */
function Standing({ x, look, arms, upper, legs, closed, kick }: { x: number; look: Look; arms?: ReactNode; upper?: string; legs?: string; closed?: boolean; kick?: boolean }) {
  return (
    <g>
      <g className={legs}>
        <rect x={x - 5} y={76} width={4.6} height={21} rx={2.3} fill={shade(look.pants, 0.85)} />
        {!kick && <rect x={x + 0.4} y={76} width={4.6} height={21} rx={2.3} fill={look.pants} />}
      </g>
      <rect x={x - 5} y={96} width={7} height={2.6} rx={1.3} fill="#0d0f15" />
      {!kick && <rect x={x + 0.4} y={96} width={7.5} height={2.6} rx={1.3} fill="#0d0f15" />}
      {kick && <g className="a-knee"><rect x={x + 0.4} y={76} width={4.6} height={21} rx={2.3} fill={look.pants} /><rect x={x + 0.4} y={95} width={7.5} height={2.6} rx={1.3} fill="#0d0f15" /></g>}
      <g className={upper}>
        <rect x={x - 6.5} y={55} width={13} height={24} rx={5.5} fill={look.shirt} />
        <Head x={x + 1} y={46} look={look} closed={closed} />
        {arms ?? <g><rect x={x - 1.5} y={58} width={4.4} height={17} rx={2.2} fill={shade(look.shirt, 0.82)} /><circle cx={x + 0.7} cy={76} r={2.3} fill={look.skin} /></g>}
      </g>
    </g>
  );
}

/** Oturan kişi (sağa bakar). Kalça noktası (x, 80). */
function Seated({ x, y = 80, look, arms, closed, bodyClass = "a-breathe" }: { x: number; y?: number; look: Look; arms?: ReactNode; closed?: boolean; bodyClass?: string }) {
  return (
    <g>
      <rect x={x - 4} y={y - 4} width={19} height={7} rx={3.5} fill={look.pants} />
      <rect x={x + 10.5} y={y - 2} width={5.2} height={18} rx={2.6} fill={look.pants} />
      <rect x={x + 10.5} y={y + 14.6} width={8} height={2.8} rx={1.4} fill="#0d0f15" />
      <g className={bodyClass}>
        <rect x={x - 6.5} y={y - 24} width={13} height={25} rx={5.5} fill={look.shirt} />
        <Head x={x + 1} y={y - 32} look={look} closed={closed} />
        {arms}
      </g>
    </g>
  );
}

function Room({ tint, night, children }: { tint: string; night: boolean; children: ReactNode }) {
  return (
    <>
      <defs>
        <linearGradient id="wall" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#171b29" /><stop offset="1" stopColor="#11141f" /></linearGradient>
        <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
          {night ? <><stop offset="0" stopColor="#0b1030" /><stop offset="1" stopColor="#24204a" /></> : <><stop offset="0" stopColor="#3b6fd8" /><stop offset="1" stopColor="#9ec2ff" /></>}
        </linearGradient>
      </defs>
      <rect width="160" height="76" fill="url(#wall)" />
      <rect y="74" width="160" height="36" fill="#0c0f17" />
      <rect y="74" width="160" height="1.2" fill="#232838" />
      <path d="M0 92 H160 M0 102 H160" stroke="#121623" strokeWidth="0.8" />
      {/* pencere */}
      <rect x="10" y="9" width="36" height="26" rx="3" fill="url(#sky)" stroke="#262c3f" strokeWidth="1.6" />
      <path d="M28 9 V35 M10 22 H46" stroke="#262c3f" strokeWidth="1.2" />
      {night
        ? <g fill="#fff">{[[15, 14], [36, 13], [22, 28], [41, 29], [32, 18]].map(([a, b], i) => <circle key={i} cx={a} cy={b} r={0.6} className="a-glow" style={{ animationDelay: `${i * 0.4}s` }} />)}<circle cx="40" cy="16" r="2.6" fill="#f4f0d0" /></g>
        : <g fill="#fff" opacity="0.85"><ellipse cx="20" cy="16" rx="5" ry="1.8" /><ellipse cx="38" cy="28" rx="4" ry="1.4" /></g>}
      {/* duvar şeridi (ajan rengi) */}
      <rect x="54" y="12" width="20" height="14" rx="2" fill={tint} opacity="0.18" />
      <rect x="57" y="15" width="10" height="2" rx="1" fill={tint} opacity="0.6" />
      <rect x="57" y="19.5" width="14" height="1.6" rx="0.8" fill={tint} opacity="0.35" />
      {children}
    </>
  );
}

function Desk({ screen, on, tint }: { screen: Screen; on: boolean; tint: string }) {
  return (
    <g>
      <rect x="92" y="75" width="3" height="23" fill="#232838" />
      <rect x="144" y="75" width="3" height="23" fill="#232838" />
      <rect x="86" y="70" width="66" height="5.5" rx="2" fill="#2c3247" />
      <rect x="117" y="61" width="5" height="9.5" fill="#2a3044" />
      <rect x="111" y="68.6" width="17" height="2" rx="1" fill="#2a3044" />
      <rect x="101" y="37" width="38" height="25" rx="2.5" fill="#0a0d15" stroke="#30374d" strokeWidth="1.4" />
      {on ? <ScreenContent kind={screen} tint={tint} /> : <g className="a-glow"><rect x="103" y="39" width="34" height="21" rx="1.5" fill="#121726" /><circle cx="120" cy="49.5" r="3" fill="none" stroke="#2b3350" strokeWidth="1" /></g>}
      {on && <rect x="101" y="37" width="38" height="25" rx="2.5" fill={tint} opacity="0.07" className="a-glow" />}
      <rect x="95" y="67.4" width="17" height="2.8" rx="1" fill="#3a4258" />
      <g>
        <rect x="141" y="62" width="6" height="8" rx="1.5" fill="#e9e3d6" />
        <path d="M147 64.5 h1.6 a1.8 1.8 0 0 1 0 3.6 h-1.6" fill="none" stroke="#e9e3d6" strokeWidth="1" />
      </g>
    </g>
  );
}

function ScreenContent({ kind, tint }: { kind: Screen; tint: string }) {
  const bg = <rect x="103" y="39" width="34" height="21" rx="1.5" fill="#0f1422" />;
  switch (kind) {
    case "search":
      return <g>{bg}<rect x="105" y="41" width="30" height="3.4" rx="1.7" fill="#1e2740" /><circle cx="107.6" cy="42.7" r="1" fill={tint} />
        <g className="a-lines">{[46, 49.6, 53.2, 56.8].map((y, i) => <rect key={i} x="105" y={y} width={[24, 18, 26, 14][i]} height="2" rx="1" fill={i === 0 ? tint : "#3a4566"} />)}</g></g>;
    case "cards":
      return <g>{bg}{[105, 116.5, 128].map((x, c) => <g key={c}><rect x={x} y="41" width="9.5" height="2" rx="1" fill="#3a4566" />
        <g className="a-lines">{[45, 50, 55].slice(0, 3 - (c === 2 ? 1 : 0)).map((y, i) => <rect key={i} x={x} y={y} width="9.5" height="4" rx="1" fill={c === 1 && i === 0 ? tint : "#24304d"} />)}</g></g>)}</g>;
    case "check":
      return <g>{bg}{[42.5, 47.5, 52.5].map((y, i) => <g key={i}><rect x="105" y={y} width="3.4" height="3.4" rx="1" fill={i < 2 ? "#34d399" : "#24304d"} className={i === 2 ? "a-glow" : undefined} /><rect x="110.5" y={y + 0.7} width={[22, 17, 20][i]} height="2" rx="1" fill="#3a4566" /></g>)}
        <g className="a-lines"><rect x="105" y="57.5" width="26" height="1.4" rx="0.7" fill={tint} /></g></g>;
    case "doc":
      return <g><rect x="103" y="39" width="34" height="21" rx="1.5" fill="#e9ecf5" /><rect x="106" y="41.5" width="16" height="2.4" rx="1" fill="#1d2233" />
        <g className="a-lines">{[45.5, 48.5, 51.5, 54.5].map((y, i) => <rect key={i} x="106" y={y} width={[27, 24, 26, 15][i]} height="1.6" rx="0.8" fill="#8a91a8" />)}</g><rect x="121.5" y="54" width="0.9" height="2.6" fill={tint} className="a-glow" /></g>;
    case "phone":
      return <g>{bg}<rect x="114.5" y="40.2" width="11" height="18.6" rx="2" fill="#1a2135" stroke={tint} strokeWidth="0.8" />
        <rect x="116" y="42" width="8" height="10" rx="1" fill={tint} opacity="0.55" className="a-glow" /><g className="a-lines"><rect x="116" y="53.5" width="8" height="1.4" rx="0.7" fill="#fff" /><rect x="116" y="56" width="5" height="1.2" rx="0.6" fill="#8a91a8" /></g></g>;
    case "tags":
      return <g>{bg}<rect x="105" y="41.5" width="24" height="2.6" rx="1.3" fill="#fff" opacity="0.85" />
        <g className="a-lines">{[[105, 46.5, 9], [115.5, 46.5, 12], [105, 51, 13], [119.5, 51, 8], [105, 55.5, 7]].map(([x, y, w], i) => <rect key={i} x={x} y={y} width={w} height="3" rx="1.5" fill={i % 2 ? "#24304d" : tint} opacity={i % 2 ? 1 : 0.8} />)}</g></g>;
    case "shield":
      return <g>{bg}<path d="M120 41.5 l6 2.2 v4.6 c0 4 -2.6 6.6 -6 7.8 c-3.4 -1.2 -6 -3.8 -6 -7.8 v-4.6 z" fill="#1e2740" stroke={tint} strokeWidth="0.9" />
        <path d="M117.4 48.6 l1.9 1.9 l3.4 -3.6" stroke="#34d399" strokeWidth="1.2" fill="none" strokeLinecap="round" className="a-glow" /><g className="a-lines"><rect x="105" y="57.6" width="30" height="1.2" rx="0.6" fill="#3a4566" /></g></g>;
    case "film":
      return <g>{bg}<g className="a-lines">{[105, 116.5, 128].map((x, i) => <rect key={i} x={x} y="43" width="9.5" height="9" rx="1" fill={["#f5b544", tint, "#38bdf8"][i]} opacity="0.75" />)}</g>
        <rect x="105" y="54.5" width="32" height="3" rx="1" fill="#1e2740" /><rect x="107" y="55.3" width="6" height="1.4" rx="0.7" fill="#fff" opacity="0.7" /></g>;
    case "wave":
      return <g>{bg}<g className="a-wave">{Array.from({ length: 13 }, (_, i) => <rect key={i} x={105 + i * 2.45} y={43.5} width="1.5" height="12" rx="0.75" fill={tint} />)}</g></g>;
    case "timeline":
      return <g>{bg}<rect x="105" y="40.5" width="18" height="9.5" rx="1" fill="#23304f" /><path d="M112.6 43.3 l3.4 2 l-3.4 2 z" fill="#fff" opacity="0.8" />
        {[[105, 52, 10, tint], [116, 52, 14, "#5d8bff"], [105, 55.6, 16, "#34d399"], [122, 55.6, 9, "#fb7185"]].map(([x, y, w, c], i) => <rect key={i} x={x as number} y={y as number} width={w as number} height="2.6" rx="0.8" fill={c as string} opacity="0.85" />)}
        <g className="a-scrub"><rect x="106" y="51" width="0.9" height="8" fill="#fff" /></g></g>;
  }
}

function Chair({ x, look }: { x: number; look: Look }) {
  return (
    <g>
      <rect x={x - 13} y={56} width={4.5} height={25} rx={2.2} fill="#262b3c" />
      <rect x={x - 11} y={78} width={22} height={4.5} rx={2} fill="#2b3145" />
      <rect x={x - 1} y={82} width={2.4} height={11} fill="#20253a" />
      <path d={`M${x - 9} 96 h20`} stroke="#20253a" strokeWidth="2.4" strokeLinecap="round" />
      <circle cx={x - 9} cy={97.2} r={1.4} fill="#151927" /><circle cx={x + 11} cy={97.2} r={1.4} fill="#151927" />
      <rect x={x - 12.8} y={58} width={4} height={8} rx={2} fill={look.shirt} opacity={0.25} />
    </g>
  );
}

/* ───────────────────────── sahneler ───────────────────────── */

function Working({ m }: { m: Member }) {
  const l = m.look;
  const sleeve = shade(l.shirt, 0.82);
  const arms = (
    <>
      <g className="a-type b"><path d="M81 60 L90 67 L98 67.6" stroke={shade(l.shirt, 0.7)} strokeWidth={4.4} fill="none" strokeLinecap="round" strokeLinejoin="round" /><circle cx={99} cy={67.6} r={2.2} fill={shade(l.skin, 0.9)} /></g>
      <g className="a-type"><path d="M83 61 L92 68 L104 68" stroke={sleeve} strokeWidth={4.4} fill="none" strokeLinecap="round" strokeLinejoin="round" /><circle cx={105} cy={68} r={2.3} fill={l.skin} /></g>
    </>
  );
  return (
    <g>
      <Desk screen={m.screen} on tint={l.shirt} />
      <Chair x={80} look={l} />
      {m.key === "voice" && (
        <g>
          <path d="M132 33 L118 44" stroke="#3a4258" strokeWidth="1.4" />
          <rect x="114" y="42" width="5" height="9" rx="2.5" fill="#1c2130" stroke="#59627d" strokeWidth="0.8" />
        </g>
      )}
      <Seated x={80} look={l} arms={arms} />
      {m.key === "voice" && <path d="M74.5 47 a7.5 7.5 0 0 1 14 -2" stroke="#1b1e29" strokeWidth="2" fill="none" />}
      {m.key === "voice" && <rect x="72.5" y="45.5" width="4" height="6" rx="2" fill="#1b1e29" />}
    </g>
  );
}

function IdleScene({ m, kind }: { m: Member; kind: Idle }) {
  const l = m.look;
  const sleeve = shade(l.shirt, 0.82);
  const desk = <Desk screen={m.screen} on={false} tint={l.shirt} />;
  switch (kind) {
    case "sleep":
      return (
        <g>
          {desk}
          <Chair x={78} look={l} />
          <rect x={72} y={74} width={19} height={7} rx={3.5} fill={l.pants} />
          <rect x={86.5} y={76} width={5.2} height={18} rx={2.6} fill={l.pants} />
          <rect x={86.5} y={92.6} width={8} height={2.8} rx={1.4} fill="#0d0f15" />
          <g className="a-sleep">
            <rect x={70} y={52} width={13} height={26} rx={5.5} fill={l.shirt} transform="rotate(42 76 78)" />
            <rect x={86} y={64} width={20} height={5} rx={2.5} fill={sleeve} />
            <Head x={95} y={59} look={l} closed />
          </g>
          <ZZZ x={102} y={48} />
        </g>
      );
    case "nap":
      return (
        <g>
          {desk}
          <Chair x={84} look={l} />
          <rect x="8" y="80" width="66" height="13" rx="4" fill="#3b3157" />
          <rect x="6" y="70" width="9" height="23" rx="4" fill="#463a68" />
          <rect x="67" y="74" width="9" height="19" rx="4" fill="#463a68" />
          <rect x="11" y="93" width="3" height="5" fill="#241e35" /><rect x="66" y="93" width="3" height="5" fill="#241e35" />
          <g className="a-sleep">
            <rect x="18" y="72" width="10" height="7" rx="3.5" fill="#e8e4f4" />
            <rect x="26" y="71" width="40" height="10" rx="5" fill={l.shirt} />
            <path d="M34 70 q16 -4 34 2 v9 h-34 z" fill={shade(l.shirt, 0.55)} opacity="0.95" />
            <g transform="rotate(-90 23 70)"><Head x={23} y={70} look={l} closed /></g>
          </g>
          <ZZZ x={28} y={58} />
        </g>
      );
    case "gym":
      return (
        <g>
          {desk}
          <Chair x={86} look={l} />
          <rect x="18" y="97" width="46" height="3" rx="1.5" fill={shade(l.shirt, 0.5)} opacity="0.8" />
          <Standing x={40} look={l} upper="a-squat" legs="a-legs-squat"
            arms={<g>
              <rect x={38.5} y={59} width={4.4} height={14} rx={2.2} fill={sleeve} />
              <rect x={33} y={72} width={16} height={2.4} rx={1.2} fill="#9aa3b8" />
              <rect x={31} y={68.5} width={4} height={9} rx={1.5} fill="#2b3145" /><rect x={47} y={68.5} width={4} height={9} rx={1.5} fill="#2b3145" />
            </g>} />
          <g><rect x="62" y="90" width="5" height="8" rx="1.5" fill="#2b3145" /><rect x="60.5" y="93" width="8" height="2" rx="1" fill="#9aa3b8" /></g>
        </g>
      );
    case "game":
      return (
        <g>
          {desk}
          <Chair x={86} look={l} />
          <rect x="4" y="72" width="26" height="10" rx="2" fill="#262b3c" />
          <rect x="7" y="52" width="22" height="16" rx="1.6" fill="#0a0d15" stroke="#30374d" strokeWidth="1.2" />
          <rect x="8.5" y="53.5" width="19" height="13" rx="1" className="a-flicker" opacity="0.55" />
          <g className="a-sprite"><rect x="10" y="61" width="3" height="3" fill="#fff" /></g>
          <rect x="16.5" y="68" width="3" height="4" fill="#262b3c" />
          <ellipse cx="54" cy="91" rx="17" ry="8" fill={shade(l.shirt, 0.45)} />
          <ellipse cx="57" cy="85" rx="12" ry="9" fill={shade(l.shirt, 0.55)} />
          <g transform="translate(108 0) scale(-1 1)">
            <Seated x={54} y={86} look={l}
              arms={<g className="a-game"><path d="M55 66 L62 74 L67 73" stroke={sleeve} strokeWidth={4.2} fill="none" strokeLinecap="round" strokeLinejoin="round" /><rect x={65} y={70.6} width={8} height={4.6} rx={2.2} fill="#1b1f2c" /><circle cx={71} cy={72.9} r={0.8} fill="#fb7185" /></g>} />
          </g>
        </g>
      );
    case "coffee":
      return (
        <g>
          {desk}
          <Chair x={86} look={l} />
          <rect x="4" y="68" width="26" height="30" rx="2" fill="#232838" />
          <rect x="4" y="66" width="26" height="3" rx="1.2" fill="#2f3650" />
          <rect x="8" y="48" width="16" height="18" rx="2.5" fill="#3a4258" />
          <rect x="11" y="51" width="10" height="4" rx="1" fill="#121726" /><circle cx="13" cy="53" r="0.9" fill="#34d399" className="a-glow" />
          <rect x="13" y="58" width="6" height="5" rx="1" fill="#e9e3d6" />
          <g transform="translate(92 0) scale(-1 1)">
            <Standing x={46} look={l}
              arms={<g className="a-sip">
                <path d="M46 59 L50 69 L56 64" stroke={sleeve} strokeWidth={4.4} fill="none" strokeLinecap="round" strokeLinejoin="round" />
                <rect x={54.5} y={58.5} width={5} height={6} rx={1.2} fill="#e9e3d6" />
              </g>} />
          </g>
          <g stroke="#cfd6e8" strokeWidth="0.9" fill="none" strokeLinecap="round" opacity="0.8">
            <path d="M34.5 55 q1.5 -2 0 -4" className="a-steam" /><path d="M37 55 q1.5 -2 0 -4" className="a-steam d1" /><path d="M35.8 54 q1.5 -2 0 -4" className="a-steam d2" />
          </g>
        </g>
      );
    case "read":
      return (
        <g>
          {desk}
          <Chair x={86} look={l} />
          <rect x="70" y="40" width="1.6" height="58" fill="#2b3145" /><path d="M64 40 h14 l-3 -7 h-8 z" fill="#f5d38b" opacity="0.9" />
          <path d="M60 40 L82 98 H52 z" fill="#f5d38b" opacity="0.05" />
          <rect x="22" y="66" width="10" height="26" rx="4" fill="#2f5a63" />
          <rect x="22" y="80" width="40" height="12" rx="4" fill="#367081" />
          <rect x="54" y="72" width="9" height="20" rx="4" fill="#2f5a63" />
          <rect x="25" y="92" width="3" height="6" fill="#1b2a31" /><rect x="56" y="92" width="3" height="6" fill="#1b2a31" />
          <Seated x={38} y={82} look={l}
            arms={<g>
              <path d="M39 62 L46 70 L51 66" stroke={sleeve} strokeWidth={4.2} fill="none" strokeLinecap="round" strokeLinejoin="round" />
              <rect x={49} y={58} width={7} height={10} rx={0.8} fill="#e8e1cf" />
              <rect x={49} y={58} width={7} height={10} rx={0.8} fill="#cdbf9c" className="a-page" />
              <rect x={48} y={57.5} width={1.6} height={11} fill={shade(l.shirt, 0.55)} />
            </g>} />
        </g>
      );
    case "ball":
      return (
        <g>
          {desk}
          <Chair x={86} look={l} />
          <Standing x={40} look={l} kick
            arms={<g><rect x={38.5} y={58} width={4.4} height={15} rx={2.2} fill={sleeve} transform="rotate(-20 40 58)" /></g>} />
          <g className="a-ball"><circle cx="54" cy="88" r="4.2" fill="#f1f1f1" /><path d="M52 86 l2 -1 l2 1 l-0.6 2.2 h-2.8 z" fill="#1b1b1b" /></g>
        </g>
      );
    default: // stretch
      return (
        <g>
          {desk}
          <Chair x={86} look={l} />
          <Standing x={40} look={l}
            arms={<g>
              <g className="a-stretch"><rect x={36} y={58} width={4.4} height={16} rx={2.2} fill={shade(l.shirt, 0.7)} /></g>
              <g className="a-stretch r"><rect x={40.5} y={58} width={4.4} height={16} rx={2.2} fill={sleeve} /></g>
            </g>} />
          <g fill="#2f6b4a"><rect x="62" y="86" width="10" height="12" rx="2" fill="#3a2f2a" /><ellipse cx="67" cy="80" rx="6" ry="8" /><ellipse cx="62" cy="76" rx="4" ry="6" transform="rotate(-25 62 76)" /><ellipse cx="72" cy="75" rx="4" ry="6" transform="rotate(25 72 75)" /></g>
        </g>
      );
  }
}

function ZZZ({ x, y }: { x: number; y: number }) {
  return (
    <g fill="#c4b5ff" fontFamily="var(--display)" fontWeight="700">
      <text x={x} y={y} fontSize="7" className="a-z">z</text>
      <text x={x + 3} y={y - 2} fontSize="8.5" className="a-z d1">z</text>
      <text x={x + 1} y={y} fontSize="6" className="a-z d2">Z</text>
    </g>
  );
}

/* ───────────────────────── bileşen ───────────────────────── */

export function useActivity(intervalMs = 12000) {
  const [a, setA] = useState<Activity | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(async () => {
    try { setA(await api<Activity>("/api/activity")); setErr(""); } catch (e) { setErr((e as Error).message); }
  }, []);
  useEffect(() => {
    load();
    const t = setInterval(load, intervalMs);
    return () => clearInterval(t);
  }, [load, intervalMs]);
  return { a, err, reload: load };
}

interface DeskState { m: Member; on: boolean; state: string; sub: string | null; idle: Idle | null }

function deskStates(a: Activity, now: number): DeskState[] {
  const media = a.media;
  const ttsFresh = media.tts && (media.tts.min ?? 99) < 12;
  const renderJob = media.rendering.find((r) => r.kind === "long" || r.kind === "short");
  const voiceJob = media.rendering.find((r) => r.kind === "voice");
  return TEAM.map((m, i) => {
    let on = false; let state = ""; let sub: string | null = null;
    if (m.key === "voice") {
      on = Boolean(voiceJob || ttsFresh);
      state = on ? "Seslendiriyor" : "";
      const renders = media.rendering.filter((r) => r.kind !== "voice").length;
      sub = voiceJob?.topic ?? (on ? media.tts?.line.replace(/^\[tts\]\s*/, "").replace(/short_[\w-]+/, "short") ?? null
        : `${media.queued.voice} iş sırada${media.queued.voice && renders >= media.workers.length ? " · işçiler şu an kurguda, sıra gelince başlar" : ""}`);
    } else if (m.key === "render") {
      on = Boolean(renderJob);
      const n = media.rendering.filter((r) => r.kind !== "voice").length;
      state = on ? (n > 1 ? `${n} video birden kurguluyor` : renderJob!.kind === "short" ? "Short kurguluyor" : "Video kurguluyor") : "";
      sub = renderJob?.topic ?? `${media.queued.long + media.queued.short} video sırada · 24 saatte ${media.done24h.long + media.done24h.short} hazır`;
    } else {
      const ag = a.agents.find((x) => x.key === m.key);
      if (ag?.working) {
        on = true;
        const [what, topic] = ag.working.split(" — ");
        state = cleanText(what);
        sub = topic ?? null;
      } else if (ag?.last) {
        sub = `Son iş ${ago(new Date(now - (ag.last.min ?? 0) * 60000).toISOString())}${ag.today ? ` · bugün ${ag.today}` : ""}`;
      }
    }
    const idle = on ? null : idleFor(m.key, i, now);
    return { m, on, state: on ? state : IDLE_LABEL[idle!], sub, idle };
  });
}

/** Animasyonlu ofis: çalışan ajan bilgisayar başında, boştakiler uyuyor, spor yapıyor, oyun oynuyor… */
export function Office({ activity }: { activity: Activity | null }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60000);
    return () => clearInterval(t);
  }, []);
  const hour = (new Date(now).getUTCHours() + 3) % 24;
  const night = hour >= 19 || hour < 7;

  if (!activity) {
    return <div className="office">{TEAM.map((m) => <div key={m.key} className="desk skeleton" style={{ aspectRatio: "16 / 14" }} />)}</div>;
  }
  const desks = deskStates(activity, now);
  const busy = desks.filter((d) => d.on).length;

  return (
    <>
      <div className="office-head">
        <h2>Ofis</h2>
        <span className={`pill ${busy ? "live" : ""}`}><span className="dot" />{busy ? `${busy} ajan çalışıyor` : "Herkes molada"}</span>
      </div>
      <div className="office">
        {desks.map(({ m, on, state, sub, idle }) => (
          <article key={m.key} className={`desk ${on ? "on" : ""}`} aria-label={`${m.name}: ${state}`}>
            <svg className="scene" viewBox="0 0 160 110" role="img" aria-hidden="true">
              <Room tint={m.look.shirt} night={night}>
                {on ? <Working m={m} /> : <IdleScene m={m} kind={idle!} />}
              </Room>
            </svg>
            <div className="info">
              <div className="name">{m.name}</div>
              <div className="state ellipsis">{state}</div>
              <div className="role ellipsis" title={sub ?? m.role}>{sub ?? m.role}</div>
            </div>
          </article>
        ))}
      </div>
    </>
  );
}

/** Ses ve video üretiminin sayıları (Kaggle). */
export function StudioStats({ activity }: { activity: Activity | null }) {
  if (!activity) return null;
  const m = activity.media;
  const live = m.workers.filter((w) => w.status === "RUNNING").length;
  return (
    <div className="studio-stats">
      <div><b>{live}/{m.workers.length}</b><span>Kaggle işçisi açık</span></div>
      <div><b>{m.queued.voice}</b><span>seslendirme sırada</span></div>
      <div><b>{m.queued.long + m.queued.short}</b><span>video sırada</span></div>
      <div><b>{m.done24h.long + m.done24h.short}</b><span>son 24 saatte üretildi</span></div>
    </div>
  );
}

