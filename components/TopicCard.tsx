"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api } from "./api";
import { IconCalendar, IconCheck, IconChevronDown, IconChevronRight, IconFilm, IconRefresh, IconX } from "./Icons";
import { ago, chColor, cleanText, hhmm, isWarnNote, useToast } from "./ui";
import type { Channel, Claim, Script, Topic } from "@/lib/types";

export const STATUS_TR: Record<string, string> = {
  pending: "Aday", approved: "Onaylandı", rejected: "Elendi", verified: "Doğrulandı",
  scripted: "Hazırlanıyor", ready: "Hazır", published: "Yayında",
};
const STATUS_PILL: Record<string, string> = {
  pending: "warn", approved: "accent", verified: "accent", scripted: "accent", ready: "ok", published: "", rejected: "bad",
};
const VERDICT: Record<string, [string, string]> = {
  verified: ["Doğru", "ok"], disputed: ["Tartışmalı", "warn"], false: ["Yanlış", "bad"], unverifiable: ["Doğrulanamadı", "warn"],
};
const TTL = 2 * 86400e3;

type Action = "approve" | "reject" | "reset" | "plan" | "unplan" | "uploaded";
const DONE_MSG: Record<Action, string> = {
  approve: "Video hazırlanacak — doğrulama, senaryo, ses ve kurgu sırayla yapılır",
  reject: "Elendi",
  reset: "Adaylara geri alındı",
  plan: "Bugün yüklenecek olarak işaretlendi, hatırlatma gelecek",
  unplan: "Yükleme planı kaldırıldı",
  uploaded: "Yüklendi — dosyalar silindi",
};

export function Countdown({ topic }: { topic: Topic }) {
  if (!topic.ready_at) return null;
  const left = new Date(topic.ready_at).getTime() + TTL - Date.now();
  const h = Math.max(0, Math.floor(left / 3600e3));
  const pct = Math.max(0, Math.min(100, (left / TTL) * 100));
  const txt = h >= 24 ? `${Math.floor(h / 24)} gün ${h % 24} sa` : h > 0 ? `${h} saat` : "1 saatten az";
  return (
    <div className={`countdown ${h < 12 ? "soon" : ""}`}>
      <div className="bar"><i style={{ width: `${pct}%` }} /></div>
      <div className="lbl"><span>Yüklendi işaretlenmezse silinir</span><b>{txt}</b></div>
    </div>
  );
}

export function useTopicAction(onDone: () => void | Promise<void>) {
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const act = async (t: Topic, action: Action) => {
    if (action === "uploaded" && !confirm(`“${t.title}” YouTube'a yüklendi mi?\n\nVideo, short, kapak ve ses dosyaları silinecek; konu Yayında'ya geçecek.`)) return;
    setBusy(`${t.id}:${action}`);
    try {
      await api(`/api/topics/${t.id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      toast(DONE_MSG[action]);
      await onDone();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(null);
    }
  };
  return { act, busy };
}

export function TopicCard({ topic: t, channel, onChanged }: { topic: Topic; channel?: Channel; onChanged: () => void | Promise<void> }) {
  const [open, setOpen] = useState(false);
  const { act, busy } = useTopicAction(onChanged);
  const color = chColor(channel?.slug);
  const isBusy = busy?.startsWith(t.id) ?? false;
  const note = cleanText(t.notes);

  return (
    <article className="topic" style={{ ["--ch" as string]: color }}>
      <div className="topic-meta">
        {channel && <span className="chname"><i />{channel.name}</span>}
        <span className={`pill ${STATUS_PILL[t.status] ?? ""}`}>{STATUS_TR[t.status] ?? t.status}</span>
        {t.status === "pending" && <span className={`pill ${t.checked_at ? "ok" : ""}`}>{t.checked_at ? "Doğrulandı" : "Doğrulanıyor"}</span>}
        {t.score != null && <span>puan {t.score}</span>}
        <span style={{ marginLeft: "auto" }}>{ago(t.updated_at ?? t.created_at)}</span>
      </div>

      <h3>{t.title}</h3>
      {t.angle && <div className="angle clamp2">{t.angle}</div>}

      {t.status === "ready" && t.publish_state === "planned" && (
        <div className="planned"><IconCalendar />Bugün yüklenecek{t.remind_at ? ` · hatırlatma ${hhmm(t.remind_at)}` : ""}</div>
      )}
      {t.status === "ready" && <Countdown topic={t} />}
      {note && (t.status !== "ready" || isWarnNote(t.notes)) && <div className={`note ${isWarnNote(t.notes) ? "warn" : ""}`}>{note}</div>}

      <div className="btns">
        {t.status === "ready" && (
          <>
            <OpenPackage topic={t} primary />
            {t.publish_state === "planned"
              ? <button className="btn sm ghost" disabled={isBusy} onClick={() => act(t, "unplan")}>Planı kaldır</button>
              : <button className="btn sm" disabled={isBusy} onClick={() => act(t, "plan")}><IconCalendar />Bugün yükleyeceğim</button>}
            <button className="btn sm ok" disabled={isBusy} onClick={() => act(t, "uploaded")}><IconCheck />Yüklendi</button>
          </>
        )}
        {(t.status === "scripted" || t.status === "published") && <OpenPackage topic={t} />}
        {t.status === "pending" && (
          <>
            <button className="btn sm ok" disabled={isBusy} onClick={() => act(t, "approve")}><IconCheck />Video yap</button>
            <button className="btn sm danger" disabled={isBusy} onClick={() => act(t, "reject")}><IconX />Ele</button>
          </>
        )}
        {t.status === "rejected" && <button className="btn sm" disabled={isBusy} onClick={() => act(t, "reset")}><IconRefresh />Adaylara geri al</button>}
        <button className="btn sm ghost" onClick={() => setOpen(!open)} aria-expanded={open} style={{ flex: "0 0 auto" }}>
          {open ? "Kapat" : "Detay"}<IconChevronDown style={{ transform: open ? "rotate(180deg)" : undefined }} />
        </button>
      </div>

      {open && <TopicDetail topic={t} />}
    </article>
  );
}

function OpenPackage({ topic, primary }: { topic: Topic; primary?: boolean }) {
  if (!topic.script_id) return null;
  return (
    <Link href={`/scripts/${topic.script_id}`} className={`btn sm ${primary ? "primary" : ""}`} style={{ flexBasis: primary ? "100%" : undefined }}>
      <IconFilm />{topic.status === "ready" ? "Videoyu aç ve indir" : "Paketi aç"}<IconChevronRight />
    </Link>
  );
}

function TopicDetail({ topic }: { topic: Topic }) {
  const [data, setData] = useState<{ claims: Claim[]; scripts: Script[] } | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    api<{ claims: Claim[]; scripts: Script[] }>(`/api/topics/${topic.id}`).then(setData).catch((e) => setErr(e.message));
  }, [topic.id]);

  if (err) return <div className="detail err-text">{err}</div>;
  if (!data) return <div className="detail muted small">Yükleniyor…</div>;
  const script = data.scripts[0];
  return (
    <div className="detail">
      {topic.summary && <p style={{ margin: 0 }}>{topic.summary}</p>}
      {topic.why_now && <div className="small muted"><b style={{ color: "var(--text-2)" }}>Neden şimdi:</b> {topic.why_now}</div>}
      {topic.status === "ready" && cleanText(topic.notes) && <div className="small muted">{cleanText(topic.notes)}</div>}
      {script && <div className="small muted">Senaryo · {script.word_count ?? "?"} kelime · yaklaşık {Math.round((script.est_duration_sec ?? 0) / 60)} dk</div>}
      <div>
        <h4>Kaynaklar</h4>
        {topic.sources.length === 0 && <div className="small muted">Yok</div>}
        {topic.sources.slice(0, 8).map((s, i) => <a key={i} className="src ellipsis" href={s.url} target="_blank" rel="noreferrer">{s.title || s.url}</a>)}
      </div>
      <div>
        <h4>Doğrulanan bilgiler · {data.claims.length}</h4>
        {data.claims.length === 0 && <div className="small muted">Henüz doğrulama yapılmadı.</div>}
        {data.claims.map((c) => {
          const [lbl, cls] = VERDICT[c.verdict] ?? [c.verdict, ""];
          return (
            <div key={c.id} className="claim">
              <div className="row" style={{ marginBottom: 4 }}>
                <span className={`pill ${cls}`}>{lbl}</span>
                {c.confidence != null && <span className="xs muted">%{Math.round(c.confidence * 100)} güven</span>}
              </div>
              <div>{c.claim}</div>
              {c.evidence && <div className="small muted" style={{ marginTop: 2 }}>{c.evidence}</div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
