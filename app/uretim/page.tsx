"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { api, mediaUrl, post } from "@/components/api";
import { IconRefresh, IconShorts, IconSpark, IconX } from "@/components/Icons";
import { chColor, useToast } from "@/components/ui";
import type { Channel } from "@/lib/types";

interface Production {
  id: string; channel_id: string; parent_id: string | null; kind: "ambient" | "ambient_short" | "text_short" | "blocky_short" | "quran_short";
  status: string; title: string; plan: Record<string, unknown>; seo: { title?: string; description?: string; tags?: string[] };
  duration_sec: number | null; for_date: string | null; publish_at: string | null; video_path: string | null;
  youtube_id: string | null; drive_link: string | null; error: string | null; attempts: number; created_at: string;
}

type TabKey = "done" | "queue" | "failed";
const TABS: { key: TabKey; label: string }[] = [
  { key: "done", label: "Hazır / Yüklendi" },
  { key: "queue", label: "Sırada" },
  { key: "failed", label: "Hata" },
];
const KIND_TR: Record<string, string> = { ambient: "Uzun ambiyans", ambient_short: "Ambiyans short", text_short: "Yazılı short", blocky_short: "3B animasyon short", quran_short: "Kuran shortu" };
const STATUS_TR: Record<string, string> = {
  queued: "Sırada", rendering: "Hazırlanıyor", rendered: "Hazır (yükle)", uploaded: "YouTube'da", failed: "Hata",
};

const when = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("tr-TR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "";
const hours = (sec: number | null) => (sec ? (sec >= 3600 ? `${(sec / 3600).toFixed(sec % 3600 ? 1 : 0)} saat` : `${sec} sn`) : "");

function Inner() {
  const toast = useToast();
  const router = useRouter();
  const tab = (useSearchParams().get("tab") as TabKey) || "done";
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelId, setChannelId] = useState("all");
  const [data, setData] = useState<{ items: Production[]; counts: Record<string, number> } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ channels: Channel[] }>("/api/channels")
      .then((r) => setChannels(r.channels.filter((c) => (c.settings as Record<string, unknown>)?.format)))
      .catch((e) => toast(e.message, true));
  }, [toast]);

  const load = useCallback(async () => {
    setData(await api(`/api/productions?channel_id=${channelId}&tab=${tab}`));
  }, [channelId, tab]);
  useEffect(() => { setData(null); load().catch((e) => toast(e.message, true)); }, [load, toast]);
  useEffect(() => {
    if (tab !== "queue") return;
    const t = setInterval(() => load().catch(() => {}), 30000);
    return () => clearInterval(t);
  }, [tab, load]);

  const plan = async () => {
    if (channelId === "all") { toast("Önce bir kanal seç", true); return; }
    setBusy(true);
    try {
      const r = await post<{ created: number }>("/api/productions/plan", { channel_id: channelId, count: 2 });
      toast(`${r.created} üretim planlandı; işçi sırayla hazırlayacak`);
      router.replace("/uretim?tab=queue", { scroll: false });
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  };

  const chOf = (id: string) => channels.find((c) => c.id === id);

  return (
    <>
      <h1>Üretim</h1>
      <p className="small muted" style={{ margin: "4px 0 16px" }}>
        Sessiz kanallar: uzun ambiyans videoları (Kaggle'da), onlardan kesilen shortlar ve yazılı shortlar. İndir, YouTube'a yükle, “Yüklendi” de: dosyalar silinir, yer açılır.
      </p>

      <div className="chips" role="tablist" aria-label="Kanal">
        <button className={`chip ${channelId === "all" ? "on" : ""}`} onClick={() => setChannelId("all")}>Tümü</button>
        {channels.map((c) => (
          <button key={c.id} className={`chip ${channelId === c.id ? "on" : ""}`} onClick={() => setChannelId(c.id)}>
            <span className="cdot" style={{ background: chColor(c.slug) }} />{c.name}
          </button>
        ))}
      </div>

      <div className="seg" role="tablist" aria-label="Durum" style={{ marginTop: 10 }}>
        {TABS.map((t) => (
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? "on" : ""}
            onClick={() => router.replace(`/uretim?tab=${t.key}`, { scroll: false })}>
            {t.label}{(data?.counts[t.key] ?? 0) > 0 && <span className="n">{data?.counts[t.key]}</span>}
          </button>
        ))}
      </div>

      <div className="stack" style={{ marginTop: 14 }}>
        {data === null && [0, 1, 2].map((i) => <div key={i} className="skeleton" style={{ height: 110 }} />)}
        {data?.items.length === 0 && <div className="empty"><IconShorts /><div>Bu sekmede üretim yok.</div></div>}
        {data?.items.map((p) => <Card key={p.id} p={p} channel={chOf(p.channel_id)} onChanged={load} />)}
      </div>

      <section className="section card">
        <h3>Elle üret</h3>
        <p className="small muted" style={{ margin: "4px 0 12px" }}>
          Otomatik pilot her gün kanal ayarındaki sayı kadar üretir. Seçili kanal için yarına 2 üretim daha eklemek istersen:
        </p>
        <button className="btn" disabled={busy || channelId === "all"} onClick={plan}><IconSpark />{busy ? "Yazılıyor…" : "2 üretim ekle"}</button>
      </section>
    </>
  );
}

function Card({ p, channel, onChanged }: { p: Production; channel?: Channel; onChanged: () => Promise<void> }) {
  const toast = useToast();
  const [video, setVideo] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (p.video_path) mediaUrl(p.video_path).then(setVideo).catch(() => {}); }, [p.video_path]);

  // Telefonda dosya olarak insin (tarayıcıda oynatılıp kaydedilen kopya YouTube'da önizleme hatası verebiliyor)
  const download = async () => {
    try {
      const name = `${(p.seo?.title || p.title).replace(/#\w+/g, "").replace(/[^\p{L}\p{N} _-]+/gu, "").trim().slice(0, 60) || "short"}.mp4`;
      window.location.href = await mediaUrl(p.video_path!, name);
    } catch (e) { toast((e as Error).message, true); }
  };

  const copy = async (what: "title" | "desc" | "tags") => {
    const t = what === "title" ? (p.seo?.title || p.title) : what === "desc" ? (p.seo?.description || "") : (p.seo?.tags || []).join(", ");
    try { await navigator.clipboard.writeText(t); toast("Kopyalandı"); } catch { toast("Kopyalanamadı", true); }
  };

  const act = async (action: "retry" | "delete" | "uploaded") => {
    let youtube_url: string | undefined;
    if (action === "uploaded") {
      const u = prompt("YouTube bağlantısı (isteğe bağlı). Dosyalar Kaggle'dan ve depodan silinecek.");
      if (u === null) return;
      youtube_url = u.trim() || undefined;
    }
    if (action === "delete" && !confirm(`“${p.title}” silinsin mi?${p.youtube_id ? "\n\nYouTube'daki video silinmez." : ""}`)) return;
    setBusy(true);
    try {
      await api(`/api/productions/${p.id}`, { method: "PATCH", body: JSON.stringify({ action, youtube_url }) });
      toast(action === "retry" ? "Yeniden sıraya alındı" : action === "uploaded" ? "Yüklendi olarak işaretlendi" : "Silindi");
      await onChanged();
    } catch (e) { toast((e as Error).message, true); } finally { setBusy(false); }
  };

  const lines = (p.plan?.lines as string[] | undefined) ?? [];
  return (
    <article className="card stack" style={{ margin: 0, ["--ch" as string]: chColor(channel?.slug) }}>
      <div className="topic-meta">
        {channel && <span className="chname"><i />{channel.name}</span>}
        <span className="pill">{KIND_TR[p.kind]}</span>
        <span className={`pill ${p.status === "uploaded" ? "ok" : p.status === "failed" ? "warn" : ""}`}>{STATUS_TR[p.status] ?? p.status}</span>
        {p.duration_sec ? <span>{hours(p.duration_sec)}</span> : p.kind === "ambient" ? <span>{String(p.plan?.hours ?? "")} saat</span> : null}
      </div>
      <h3 style={{ margin: 0 }}>{p.seo?.title || p.title}</h3>
      {p.kind === "ambient" && typeof p.plan?.scene === "string" && <div className="small muted">{p.plan.scene}</div>}
      {lines.length > 0 && !video && <div className="small" style={{ whiteSpace: "pre-line" }}>{lines.join("\n").replace(/\*/g, "")}</div>}
      {video && <video className={`player ${p.kind === "ambient" ? "" : "v"}`} controls preload="metadata" src={video} playsInline style={{ maxHeight: 360 }} />}
      <div className="xs muted">
        {p.publish_at && <>Önerilen yayın: {when(p.publish_at)} · </>}
        {p.drive_link && <><a href={p.drive_link} target="_blank" rel="noreferrer">{p.drive_link.includes("kaggle.com") ? "Kaggle'dan indir" : "Drive'da aç"}</a> · </>}
        {p.youtube_id && <a href={`https://youtu.be/${p.youtube_id}`} target="_blank" rel="noreferrer">YouTube'da aç</a>}
      </div>
      {p.error && <div className="small err-text">{p.error.slice(0, 300)}</div>}
      <div className="row wrap">
        {video && p.status === "rendered" && <button className="btn sm primary" onClick={download}>İndir</button>}
        {p.status === "rendered" && <>
          <button className="btn sm" onClick={() => copy("title")}>Başlığı kopyala</button>
          <button className="btn sm" onClick={() => copy("desc")}>Açıklamayı kopyala</button>
          {(p.seo?.tags?.length ?? 0) > 0 && <button className="btn sm" onClick={() => copy("tags")}>Etiketleri kopyala</button>}
          <button className="btn sm" disabled={busy} onClick={() => act("uploaded")}>Yüklendi</button>
        </>}
        {p.status === "failed" && <button className="btn sm" disabled={busy} onClick={() => act("retry")}><IconRefresh />Yeniden dene</button>}
        <button className="btn sm ghost" disabled={busy} onClick={() => act("delete")}><IconX />Sil</button>
      </div>
    </article>
  );
}

export default function UretimPage() {
  return <Suspense fallback={<div className="skeleton" style={{ height: 300 }} />}><Inner /></Suspense>;
}
