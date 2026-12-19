"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { api, mediaUrl, post } from "@/components/api";
import {
  IconAlert, IconArrowLeft, IconCalendar, IconCheck, IconChevronDown, IconDownload, IconFilm, IconMic, IconRefresh, IconShield,
} from "@/components/Icons";
import { Countdown, STATUS_TR, useTopicAction } from "@/components/TopicCard";
import { chColor, CopyRow, hhmm, useToast } from "@/components/ui";
import type { Channel, Claim, FullScript, RenderJob, Risk, Seo, Short, Topic } from "@/lib/types";

interface Pack {
  script: FullScript;
  topic: Topic;
  channel: Channel;
  claims: Claim[];
  shorts: Short[];
  jobs: RenderJob[];
  descriptions: Record<string, string>;
}

const JOB_TR: Record<string, string> = { queued: "Sırada", rendering: "Kurgulanıyor", done: "Hazır", failed: "Hata verdi" };
const RISK_TR: Record<string, [string, string]> = { low: ["Düşük risk", "ok"], medium: ["Orta risk", "warn"], high: ["Yüksek risk", "bad"] };
const VERDICT: Record<string, [string, string]> = {
  verified: ["Doğru", "ok"], disputed: ["Tartışmalı", "warn"], false: ["Yanlış", "bad"], unverifiable: ["Doğrulanamadı", "warn"],
};

/** En güncel iş + oynatılabilir son hazır iş. */
function pickJobs(jobs: RenderJob[], match: (j: RenderJob) => boolean) {
  const mine = jobs.filter(match);
  return { latest: mine[0] ?? null, done: mine.find((j) => j.status === "done" && j.video_path) ?? null };
}

function useMedia(path?: string | null) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    setUrl("");
    if (path) mediaUrl(path).then(setUrl).catch(() => {});
  }, [path]);
  return url;
}

async function download(path: string, name: string) {
  window.open(await mediaUrl(path, name), "_blank");
}

function JobState({ latest, done }: { latest: RenderJob | null; done: RenderJob | null }) {
  if (!latest) return <div className="small muted">Henüz kurguya alınmadı. Otomatik pilot seslendirme bitince kuyruğa ekler.</div>;
  if (latest === done) return null;
  return (
    <div className={`small ${latest.status === "failed" ? "err-text" : "muted"}`} style={{ marginTop: 8 }}>
      {JOB_TR[latest.status] ?? latest.status}
      {latest.status === "failed" && latest.error ? ` — ${latest.error.slice(0, 220)}` : ""}
      {done && latest.status !== "failed" ? " · yeni sürüm hazırlanıyor, aşağıdaki eski sürüm" : ""}
    </div>
  );
}

function Fold({ title, icon, children, open }: { title: string; icon?: ReactNode; children: ReactNode; open?: boolean }) {
  return (
    <details className="fold" open={open}>
      <summary>{icon}{title}<IconChevronDown className="chev" /></summary>
      <div className="inner">{children}</div>
    </details>
  );
}

export default function PackagePage() {
  const { id } = useParams<{ id: string }>();
  const toast = useToast();
  const [pack, setPack] = useState<Pack | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setPack(await api<Pack>(`/api/scripts/${id}`));
  }, [id]);
  const { act, busy: topicBusy } = useTopicAction(load);

  useEffect(() => { load().catch((e) => setErr(e.message)); }, [load]);

  const pending = pack?.jobs.some((j) => j.status === "queued" || j.status === "rendering");
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => load().catch(() => {}), 20000);
    return () => clearInterval(t);
  }, [pending, load]);

  const long = pack ? pickJobs(pack.jobs, (j) => j.kind === "long") : { latest: null, done: null };
  const video = useMedia(long.done?.video_path);
  const thumb = useMedia(long.done?.thumbnail_path);

  if (err) return <div className="empty err-text">{err}</div>;
  if (!pack) return <div className="stack"><div className="skeleton" style={{ height: 40, width: "60%" }} /><div className="skeleton" style={{ height: 260 }} /></div>;

  const { script, topic, channel, claims, shorts, descriptions } = pack;
  const seo = script.seo as Partial<Seo> & { lint?: string[] };
  const risk = script.risk as Partial<Risk>;
  const slug = script.id.slice(0, 8);
  const tBusy = topicBusy?.startsWith(topic.id) ?? false;
  const uploaded = topic.publish_state === "uploaded" || topic.status === "published";

  const run = async (key: string, fn: () => Promise<unknown>, msg: string) => {
    setBusy(key);
    try { await fn(); toast(msg); await load(); } catch (e) { toast((e as Error).message, true); } finally { setBusy(null); }
  };

  return (
    <>
      <Link href="/konular?tab=ready" className="back"><IconArrowLeft />Konular</Link>
      <div className="topic-meta" style={{ ["--ch" as string]: chColor(channel.slug), marginBottom: 6 }}>
        <span className="chname"><i />{channel.name}</span>
        <span className={`pill ${topic.status === "ready" ? "ok" : topic.status === "published" ? "" : "accent"}`}>{STATUS_TR[topic.status] ?? topic.status}</span>
      </div>
      <h1>{script.title}</h1>

      {topic.status === "ready" && (
        <div className="card" style={{ marginTop: 14 }}>
          <div className="stack">
            {topic.publish_state === "planned" && (
              <div className="planned"><IconCalendar />Bugün yüklenecek{topic.remind_at ? ` · hatırlatma ${hhmm(topic.remind_at)}` : ""}</div>
            )}
            <Countdown topic={topic} />
            <div className="btns">
              {topic.publish_state === "planned"
                ? <button className="btn sm ghost" disabled={tBusy} onClick={() => act(topic, "unplan")}>Planı kaldır</button>
                : <button className="btn sm" disabled={tBusy} onClick={() => act(topic, "plan")}><IconCalendar />Bugün yükleyeceğim</button>}
              <button className="btn sm ok" disabled={tBusy} onClick={() => act(topic, "uploaded")}><IconCheck />YouTube'a yükledim</button>
            </div>
          </div>
        </div>
      )}
      {uploaded && <div className="card small muted" style={{ marginTop: 14 }}>Bu video yüklendi olarak işaretlendi; video, kapak ve ses dosyaları depodan silindi. Başlık ve açıklamalar aşağıda duruyor.</div>}

      <div className="pkg-grid">
        <section className="card stack">
          <div className="row"><IconFilm width={18} height={18} /><h2 className="grow">Uzun video</h2>{long.done?.duration_sec ? <span className="pill">{Math.round(long.done.duration_sec / 60)} dk</span> : null}</div>
          {video ? <video className="player" controls preload="metadata" src={video} poster={thumb || undefined} playsInline /> : !uploaded && <div className="skeleton" style={{ aspectRatio: "16 / 9" }} />}
          <JobState latest={long.latest} done={long.done} />
          {long.done?.video_path && (
            <div className="btns">
              <button className="btn primary" onClick={() => download(long.done!.video_path!, `${slug}-video.mp4`)}><IconDownload />Videoyu indir</button>
              {long.done.thumbnail_path && <button className="btn" onClick={() => download(long.done!.thumbnail_path!, `${slug}-kapak.jpg`)}><IconDownload />Kapağı indir</button>}
            </div>
          )}
          {thumb && (
            <div>
              <div className="eyebrow" style={{ marginBottom: 6 }}>Kapak</div>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="thumb" src={thumb} alt="Video kapağı" />
            </div>
          )}
        </section>

        <section className="card stack">
          <div className="row"><h2 className="grow">YouTube bilgileri</h2><span className="xs muted">dokun, kopyala</span></div>
          {seo.titles?.length ? (
            <div className="stack" style={{ gap: 8 }}>
              <div className="eyebrow">Başlık seçenekleri</div>
              {seo.titles.map((t, i) => (
                <CopyRow key={i} value={t}>
                  <div className={`title-opt ${i === 0 ? "best" : ""}`}><span className="rank">{i + 1}</span><span className="val">{t}</span></div>
                </CopyRow>
              ))}
            </div>
          ) : <div className="small muted">SEO henüz hazır değil.</div>}
          {descriptions.long && <CopyRow label="Açıklama" value={descriptions.long} cut />}
          {seo.tags?.length ? <CopyRow label={`Etiketler · ${seo.tags.length}`} value={seo.tags.join(", ")} cut /> : null}
          {seo.thumbnail_text && <div className="small muted">Kapak yazısı: <b style={{ color: "var(--text)" }}>{seo.thumbnail_text}</b></div>}
          {seo.lint?.map((l) => <div key={l} className="warn-line"><IconAlert />{l}</div>)}
        </section>
      </div>

      <section className="section">
        <div className="section-head"><h2>Shorts</h2><span className="xs muted">{shorts.length} adet</span></div>
        {shorts.length === 0 && <div className="empty">Bu konu için short yok.</div>}
        <div className="shorts">
          {shorts.map((s) => <ShortCard key={s.id} s={s} jobs={pack.jobs} description={descriptions[s.id] ?? ""} uploaded={uploaded} />)}
        </div>
      </section>

      <section className="section">
        <Fold title="Kontrol: risk ve doğrulama" icon={<IconShield width={18} height={18} />}>
          <div className="stack">
            {risk.risk_level ? (
              <div className="row wrap">
                <span className={`pill ${RISK_TR[risk.risk_level]?.[1] ?? ""}`}>{RISK_TR[risk.risk_level]?.[0] ?? risk.risk_level}</span>
                <span className={`pill ${risk.monetization_ok ? "ok" : "bad"}`}>{risk.monetization_ok ? "Reklama uygun" : "Reklam riski var"}</span>
              </div>
            ) : <div className="small muted">Risk kontrolü yapılmadı.</div>}
            {risk.summary && <div className="small">{risk.summary}</div>}
            {risk.issues?.map((i, n) => (
              <div key={n} className="claim">
                <span className={`pill ${i.severity === "high" ? "bad" : "warn"}`}>{i.type}</span>
                {i.excerpt && <div className="small" style={{ marginTop: 4 }}>“{i.excerpt}”</div>}
                {i.fix && <div className="small muted">Öneri: {i.fix}</div>}
              </div>
            ))}
            <div className="eyebrow" style={{ marginTop: 6 }}>Doğrulanan bilgiler · {claims.length}</div>
            {claims.map((c) => {
              const [lbl, cls] = VERDICT[c.verdict] ?? [c.verdict, ""];
              return <div key={c.id} className="claim"><span className={`pill ${cls}`}>{lbl}</span><div className="small" style={{ marginTop: 4 }}>{c.claim}</div></div>;
            })}
          </div>
        </Fold>

        <Fold title="Senaryo">
          <div className="small muted" style={{ marginBottom: 8 }}>{script.word_count ?? "?"} kelime · yaklaşık {Math.round((script.est_duration_sec ?? 0) / 60)} dk</div>
          <div className="script-text">
            {script.hook && <><h4>Giriş</h4>{script.hook}</>}
            {script.sections.map((x, i) => <div key={i}><h4>{i + 1}. {x.heading}</h4>{x.text}</div>)}
          </div>
        </Fold>

        <Fold title="Yeniden üret" icon={<IconRefresh width={18} height={18} />}>
          <p className="small muted" style={{ marginTop: 0 }}>Genelde gerekmez; otomatik pilot hepsini yapar. Bir şey beğenmezsen buradan tek adımı yeniden çalıştır.</p>
          <div className="btns">
            <button className="btn sm" disabled={!!busy} onClick={() => run("seo", () => post("/api/agents/seo", { script_id: script.id }), "SEO yeniden yazıldı")}>{busy === "seo" ? "Yazılıyor…" : "Başlık ve açıklama"}</button>
            <button className="btn sm" disabled={!!busy} onClick={() => run("risk", () => post("/api/agents/risk", { script_id: script.id }), "Risk kontrolü bitti")}>{busy === "risk" ? "Kontrol ediliyor…" : "Risk kontrolü"}</button>
            <button className="btn sm" disabled={!!busy} onClick={() => run("voice", () => post(`/api/scripts/${script.id}/voice`), "Seslendirme sıraya alındı")}><IconMic />{busy === "voice" ? "Sıraya alınıyor…" : "Eksik sesleri seslendir"}</button>
            <button className="btn sm" disabled={!!busy} onClick={() => run("render", () => post("/api/render", { kind: "long", script_id: script.id }), "Video yeniden kurguya alındı")}><IconFilm />{busy === "render" ? "Sıraya alınıyor…" : "Videoyu yeniden kurgula"}</button>
          </div>
        </Fold>
      </section>
    </>
  );
}

function ShortCard({ s, jobs, description, uploaded }: { s: Short; jobs: RenderJob[]; description: string; uploaded: boolean }) {
  const { latest, done } = pickJobs(jobs, (j) => j.short_id === s.id);
  const video = useMedia(done?.video_path);
  const sseo = s.seo as Partial<Seo>;
  const title = sseo.titles?.[0] ?? s.title;
  return (
    <article className="card stack" style={{ margin: 0 }}>
      {video ? <video className="player v" controls preload="metadata" src={video} playsInline /> : !uploaded && <div className="skeleton" style={{ aspectRatio: "9 / 16", maxHeight: 360 }} />}
      <JobState latest={latest} done={done} />
      {done?.video_path && <button className="btn primary" onClick={() => download(done.video_path!, `short-${s.id.slice(0, 8)}.mp4`)}><IconDownload />Short'u indir</button>}
      <CopyRow label="Başlık" value={title} />
      {description && <CopyRow label="Açıklama" value={description} cut />}
    </article>
  );
}
