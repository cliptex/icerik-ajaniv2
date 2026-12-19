"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { api } from "@/components/api";
import { IconChevronDown, IconChevronRight, IconPlay, IconX } from "@/components/Icons";
import { NotifyButton } from "@/components/Notify";
import { Office, StudioStats, useActivity } from "@/components/Office";
import { TopicCard } from "@/components/TopicCard";
import { cleanText, hhmm, useToast } from "@/components/ui";
import type { Channel, Topic } from "@/lib/types";

type LogEntry = { idle: boolean; action: string; detail?: string; channel?: string; error?: string; at?: string };
type Since = { since: string; researched: number; approved: number; ready: number; longs: number; shorts: number; errors: number; uploaded: number; readyTitles: string[] };

const LAST_KEY = "ia_last_seen";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function greeting() {
  const h = (new Date().getUTCHours() + 3) % 24;
  return h < 6 ? "İyi geceler" : h < 12 ? "Günaydın" : h < 18 ? "İyi günler" : "İyi akşamlar";
}

/** Açılışta: "Hoş geldin Enes, son girişinden beri bunlar oldu". */
function Welcome() {
  const [data, setData] = useState<Since | null>(null);
  const [first, setFirst] = useState(false);
  const [hidden, setHidden] = useState(true);

  useEffect(() => {
    let last: string | null = null;
    try {
      if (sessionStorage.getItem("ia_welcomed")) return;
      sessionStorage.setItem("ia_welcomed", "1");
      last = localStorage.getItem(LAST_KEY);
      localStorage.setItem(LAST_KEY, new Date().toISOString());
    } catch { /* gizli mod: depolama yoksa yine göster */ }
    setFirst(!last);
    setHidden(false);
    api<Since>(`/api/since${last ? `?t=${encodeURIComponent(last)}` : ""}`).then(setData).catch(() => {});
  }, []);

  if (hidden) return null;
  const sinceTxt = data
    ? first ? "Son 24 saatte" : `Son girişinden (${new Date(data.since).toLocaleString("tr-TR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" })}) beri`
    : "";
  const quiet = data && !data.researched && !data.ready && !data.longs && !data.shorts && !data.uploaded;

  return (
    <section className="welcome" role="status">
      <button className="btn sm icon ghost close" onClick={() => setHidden(true)} aria-label="Kapat"><IconX /></button>
      <div className="eyebrow">Bildirim</div>
      <h2 style={{ marginTop: 4 }}>Hoş geldin Enes</h2>
      <div className="small muted" style={{ marginTop: 2 }}>
        {!data ? "Neler olduğuna bakıyorum…" : quiet ? `${sinceTxt} sakin geçti; ajanlar sırasını bekliyor.` : `${sinceTxt} bunlar oldu:`}
      </div>
      {data && !quiet && (
        <>
          <div className="welcome-stats">
            <div><b>{data.ready}</b><span>video hazır</span></div>
            <div><b>{data.longs}</b><span>uzun video</span></div>
            <div><b>{data.shorts}</b><span>short</span></div>
            <div><b>{data.researched}</b><span>yeni konu</span></div>
            <div><b>{data.approved}</b><span>editör onayı</span></div>
            <div><b>{data.uploaded}</b><span>yüklendi</span></div>
          </div>
          {data.readyTitles.length > 0 && (
            <ul className="welcome-list">{data.readyTitles.map((t) => <li key={t}>{t}</li>)}</ul>
          )}
          {data.errors > 0 && <div className="xs muted" style={{ marginTop: 8 }}>{data.errors} ajan denemesi hata verdi; otomatik olarak tekrar denendi.</div>}
        </>
      )}
    </section>
  );
}

export default function Home() {
  const toast = useToast();
  const { a: activity } = useActivity();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [ready, setReady] = useState<Topic[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [auto, setAuto] = useState<{ current: string | null; log: LogEntry[] }>({ current: null, log: [] });
  const [running, setRunning] = useState(false);

  const load = useCallback(async () => {
    const r = await api<{ topics: Topic[]; counts: Record<string, number> }>("/api/topics?channel_id=all&status=ready");
    setReady(r.topics);
    setCounts(r.counts);
  }, []);

  const poll = useCallback(async () => {
    const st = await api<{ running: boolean; current: string | null; log: LogEntry[] }>("/api/autopilot/status");
    setAuto({ current: st.current, log: st.log.slice(-25) });
    return st;
  }, []);

  useEffect(() => {
    api<{ channels: Channel[] }>("/api/channels").then((r) => setChannels(r.channels)).catch(() => {});
    load().catch((e) => toast(e.message, true));
    poll().catch(() => {});
    const t = setInterval(() => poll().catch(() => {}), 15000);
    return () => clearInterval(t);
  }, [load, poll, toast]);

  const runAuto = async () => {
    setRunning(true);
    try {
      for (let i = 0; i < 30; i++) {
        const st = await poll();
        if (!st.running) {
          if (i > 0 && st.log.at(-1)?.idle) break;
          await api("/api/autopilot/step", { method: "POST" });
        }
        for (let k = 0; k < 90; k++) {
          await sleep(4000);
          const s2 = await poll().catch(() => null);
          if (s2 && !s2.running) break;
        }
        await load().catch(() => {});
      }
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setRunning(false);
    }
  };

  const chOf = (id: string) => channels.find((c) => c.id === id);
  const inProgress = (counts.approved ?? 0) + (counts.verified ?? 0) + (counts.scripted ?? 0);
  const live = running || Boolean(activity?.running);
  const now = auto.current ? cleanText(auto.current.replace(/^\[([^\]]+)\]\s*/, "$1 · ")) : null;

  return (
    <>
      <Welcome />

      <div>
        <div>
          <section className="hero">
            <div className="hero-top">
              <h1 className="grow"><small>{greeting()}, Enes</small>Bugün <span className="grad-text">{counts.ready ?? 0} video</span> yüklemeye hazır</h1>
            </div>
            <div className={`now-line ${live ? "live" : ""}`}>
              <span className="pulse" />
              <span className="grow ellipsis">{live && now ? now : "Otomatik pilot beklemede · her 30 dakikada kendiliğinden çalışır"}</span>
            </div>
            <div className="btns">
              <button className="btn primary" disabled={running} onClick={runAuto}><IconPlay />{running ? "Çalışıyor…" : "Şimdi çalıştır"}</button>
              <NotifyButton />
            </div>
            <div className="stats">
              <Link href="/konular?tab=ready" className="stat hl"><b>{counts.ready ?? 0}</b><span>yüklemeye hazır</span></Link>
              <Link href="/konular?tab=scripted" className="stat"><b>{inProgress}</b><span>hazırlanıyor</span></Link>
              <Link href="/konular?tab=pending" className="stat"><b>{counts.pending ?? 0}</b><span>aday konu</span></Link>
              <Link href="/konular?tab=published" className="stat"><b>{counts.published ?? 0}</b><span>yayında</span></Link>
            </div>
          </section>

          <section className="section">
            <div className="section-head">
              <h2>Yüklemeye hazır</h2>
              <Link href="/konular?tab=ready" className="more">Tümü<IconChevronRight width={15} height={15} /></Link>
            </div>
            {ready === null && <div className="topics"><div className="skeleton" style={{ height: 180 }} /><div className="skeleton" style={{ height: 180 }} /></div>}
            {ready?.length === 0 && <div className="empty">Şu an hazır video yok. Ajanlar yenilerini hazırlıyor; hazır olunca burada görünecek.</div>}
            {ready && ready.length > 0 && (
              <div className="topics">
                {ready.slice(0, 4).map((t) => <TopicCard key={t.id} topic={t} channel={chOf(t.channel_id)} onChanged={load} />)}
              </div>
            )}
          </section>

        </div>

      </div>

      <section className="section">
        <Office activity={activity} />
        <StudioStats activity={activity} />
      </section>

      <section className="section">
        <details className="fold">
          <summary>Akış<span className="xs muted" style={{ fontWeight: 500 }}>son işlemler · {auto.log.length}</span><IconChevronDown className="chev" /></summary>
          <div className="inner">
            {auto.log.length === 0 && <div className="small muted">Henüz kayıt yok.</div>}
            <ul className="feed">
              {[...auto.log].reverse().map((l, i) => (
                <li key={i} className={l.error ? "err" : l.idle ? "" : "ok"}>
                  <time>{l.at ? hhmm(l.at) : ""}</time>
                  <span className="mark" />
                  <span className="txt">
                    {l.channel && <span className="ch">{l.channel} · </span>}
                    {cleanText(l.action)}
                    {l.detail && <span className="muted"> — {cleanText(l.detail)}</span>}
                    {l.error && <> — {cleanText(l.error).slice(0, 140)}</>}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </details>
      </section>
    </>
  );
}
