"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { api, mediaUrl, post } from "@/components/api";
import { IconCheck, IconDownload, IconRefresh, IconShorts, IconSpark, IconX } from "@/components/Icons";
import { chColor, cleanText, CopyRow, useToast } from "@/components/ui";
import type { Channel, RenderJob, Seo, Short } from "@/lib/types";

type TabKey = "ready" | "progress" | "uploaded";
const TABS: { key: TabKey; label: string }[] = [
  { key: "ready", label: "Hazır" },
  { key: "progress", label: "Hazırlanıyor" },
  { key: "uploaded", label: "Yüklendi" },
];
const HINT: Record<TabKey, string> = {
  ready: "İndir, başlık ve açıklamayı kopyala, YouTube'a Shorts olarak yükle; sonra Yüklendi'ye bas. 2 gün içinde işaretlenmeyen short silinir.",
  progress: "Yazılan shortlar kaynaklarla doğrulanıyor, seslendiriliyor ve kurgulanıyor. Doğrulamayı geçemeyen short otomatik elenir.",
  uploaded: "Yüklediğin shortlar. Dosyaları silindi; başlıklar tekrar yazılmasın diye kayıt 30 gün kalır.",
};
const STEP_TR: Record<string, string> = { draft: "Doğrulanıyor", verified: "Ses ve video", ready: "Hazır", uploaded: "Yüklendi" };
const TTL = 2 * 24 * 3600e3;

interface ListResp { shorts: Short[]; jobs: RenderJob[]; descriptions: Record<string, string>; counts: Record<string, number> }

const fmtDate = (ymd: string | null) =>
  ymd ? new Date(`${ymd}T09:00:00Z`).toLocaleDateString("tr-TR", { day: "numeric", month: "long", weekday: "long", timeZone: "UTC" }) : "";

function ShortsInner() {
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const tab = (params.get("tab") as TabKey) || "ready";
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelId, setChannelId] = useState("all");
  const [data, setData] = useState<ListResp | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ channels: Channel[] }>("/api/channels").then((r) => setChannels(r.channels)).catch((e) => toast(e.message, true));
  }, [toast]);

  const load = useCallback(async () => {
    setData(await api<ListResp>(`/api/shorts?channel_id=${channelId}&tab=${tab}`));
  }, [channelId, tab]);

  useEffect(() => { setData(null); load().catch((e) => toast(e.message, true)); }, [load, toast]);

  const pending = data?.jobs.some((j) => j.status === "queued" || j.status === "rendering");
  useEffect(() => {
    if (!pending && tab !== "progress") return;
    const t = setInterval(() => load().catch(() => {}), 30000);
    return () => clearInterval(t);
  }, [pending, tab, load]);

  const generate = async () => {
    if (channelId === "all") { toast("Önce yukarıdan bir kanal seç", true); return; }
    setBusy(true);
    try {
      const r = await post<{ shorts: Short[] }>("/api/agents/short-series", { channel_id: channelId, count: 2 });
      toast(`${r.shorts.length} short yazıldı; doğrulama ve video sırayla hazırlanacak`);
      router.replace("/shorts?tab=progress", { scroll: false });
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const chOf = (id: string | null) => channels.find((c) => c.id === id);
  // Hazır sekmesi yayın gününe göre gruplanır
  const groups = new Map<string, Short[]>();
  for (const s of data?.shorts ?? []) {
    const k = s.for_date ?? "";
    groups.set(k, [...(groups.get(k) ?? []), s]);
  }

  return (
    <>
      <h1>Shorts</h1>
      <p className="small muted" style={{ margin: "4px 0 16px" }}>Her gün kanal başına yazılan bağımsız kısa videolar: seri, özel gün ve trend kalıplarına göre.</p>

      <div className="chips" role="tablist" aria-label="Kanal">
        <button className={`chip ${channelId === "all" ? "on" : ""}`} onClick={() => setChannelId("all")}>Tüm kanallar</button>
        {channels.map((c) => (
          <button key={c.id} className={`chip ${channelId === c.id ? "on" : ""}`} onClick={() => setChannelId(c.id)}>
            <span className="cdot" style={{ background: chColor(c.slug) }} />{c.name}
          </button>
        ))}
      </div>

      <div className="seg" role="tablist" aria-label="Durum" style={{ marginTop: 10 }}>
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? "on" : ""}
            onClick={() => router.replace(`/shorts?tab=${t.key}`, { scroll: false })}>
            {t.label}{(data?.counts[t.key] ?? 0) > 0 && <span className="n">{data?.counts[t.key]}</span>}
          </button>
        ))}
      </div>

      <p className="xs muted" style={{ margin: "12px 2px" }}>{HINT[tab]}</p>

      {data === null && <div className="shorts">{[0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 320 }} />)}</div>}
      {data?.shorts.length === 0 && <div className="empty"><IconShorts /><div>Bu sekmede short yok.</div></div>}
      {[...groups.entries()].map(([day, list]) => (
        <section key={day} style={{ marginBottom: 18 }}>
          {day && <div className="eyebrow" style={{ margin: "6px 2px 8px" }}>{fmtDate(day)}</div>}
          <div className="shorts">
            {list.map((s) => (
              <ShortCard key={s.id} s={s} channel={chOf(s.channel_id)} jobs={data!.jobs}
                description={data!.descriptions[s.id] ?? ""} onChanged={load} />
            ))}
          </div>
        </section>
      ))}

      <section className="section card">
        <h3>Elle short yaz</h3>
        <p className="small muted" style={{ margin: "4px 0 12px" }}>
          {channelId === "all" ? "Yukarıdan bir kanal seç." : `${chOf(channelId)?.name ?? "Kanal"} için yarına 2 short yazılır. Otomatik pilot zaten her gün kanal ayarındaki sayı kadar yazar.`}
        </p>
        <button className="btn" disabled={busy || channelId === "all"} onClick={generate}>
          <IconSpark />{busy ? "Yazılıyor…" : "2 short yaz"}
        </button>
      </section>
    </>
  );
}

function ShortCard({ s, channel, jobs, description, onChanged }: {
  s: Short; channel?: Channel; jobs: RenderJob[]; description: string; onChanged: () => Promise<void>;
}) {
  const toast = useToast();
  const [video, setVideo] = useState("");
  const [busy, setBusy] = useState(false);
  const mine = jobs.filter((j) => j.short_id === s.id);
  const done = mine.find((j) => j.kind === "short" && j.status === "done" && j.video_path);
  const failed = mine[0]?.status === "failed" ? mine[0] : null;
  const seo = s.seo as Partial<Seo>;
  const title = seo.titles?.[0] ?? s.title;
  const src = s.source_ref ?? {};

  useEffect(() => {
    setVideo("");
    if (done?.video_path) mediaUrl(done.video_path).then(setVideo).catch(() => {});
  }, [done?.video_path]);

  const act = async (action: "uploaded" | "delete" | "retry") => {
    if (action === "uploaded" && !confirm(`“${title}” YouTube'a yüklendi mi?\n\nVideo ve ses dosyaları silinecek.`)) return;
    if (action === "delete" && !confirm(`“${title}” silinsin mi?`)) return;
    setBusy(true);
    try {
      await api(`/api/shorts/${s.id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      toast(action === "uploaded" ? "Yüklendi olarak işaretlendi" : action === "delete" ? "Short silindi" : "Yeniden denenecek");
      await onChanged();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const download = async () => {
    if (done?.video_path) window.open(await mediaUrl(done.video_path, `${(s.series ?? "short")}-${s.id.slice(0, 6)}.mp4`), "_blank");
  };

  const left = s.ready_at ? new Date(s.ready_at).getTime() + TTL - Date.now() : null;

  return (
    <article className="card stack" style={{ margin: 0, ["--ch" as string]: chColor(channel?.slug) }}>
      <div className="topic-meta">
        {channel && <span className="chname"><i />{channel.name}</span>}
        {s.series && <span className="pill">{s.occasion ? "Özel gün" : s.series}</span>}
        <span className={`pill ${s.status === "ready" ? "ok" : ""}`}>{STEP_TR[s.status] ?? s.status}</span>
      </div>
      {video ? <video className="player v" controls preload="metadata" src={video} playsInline />
        : s.status !== "uploaded" && <div className="skeleton" style={{ aspectRatio: "9 / 16", maxHeight: 300 }} />}
      {failed && <div className="small err-text">Hata: {failed.error?.slice(0, 200)}</div>}
      {s.notes && s.status !== "ready" && <div className="xs muted">{cleanText(s.notes)}</div>}
      {done?.video_path && <button className="btn primary" onClick={download}><IconDownload />Short'u indir</button>}
      <CopyRow label="Başlık" value={title} />
      {description && <CopyRow label="Açıklama" value={description} cut />}
      {src.label && (
        <div className="xs muted">Kaynak: {src.url ? <a href={src.url} target="_blank" rel="noreferrer">{src.label}</a> : src.label}</div>
      )}
      {left !== null && s.status === "ready" && (
        <div className={`xs ${left < 12 * 3600e3 ? "err-text" : "muted"}`}>
          Yüklendi işaretlenmezse {Math.max(0, Math.floor(left / 3600e3))} saat içinde silinir
        </div>
      )}
      <div className="row wrap">
        {s.status === "ready" && <button className="btn sm" disabled={busy} onClick={() => act("uploaded")}><IconCheck />Yüklendi</button>}
        {s.auto_errors > 0 && s.status !== "ready" && s.status !== "uploaded" && (
          <button className="btn sm" disabled={busy} onClick={() => act("retry")}><IconRefresh />Yeniden dene</button>
        )}
        {s.status !== "uploaded" && <button className="btn sm ghost" disabled={busy} onClick={() => act("delete")}><IconX />Sil</button>}
      </div>
    </article>
  );
}

export default function ShortsPage() {
  return <Suspense fallback={<div className="skeleton" style={{ height: 300 }} />}><ShortsInner /></Suspense>;
}
