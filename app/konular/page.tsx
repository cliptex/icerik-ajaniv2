"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, useCallback, useEffect, useState } from "react";
import { api } from "@/components/api";
import { IconList, IconSearch } from "@/components/Icons";
import { TopicCard } from "@/components/TopicCard";
import { chColor, useToast } from "@/components/ui";
import type { Channel, Topic, TopicStatus } from "@/lib/types";

type TabKey = TopicStatus | "all";
const TABS: { key: TabKey; label: string }[] = [
  { key: "ready", label: "Hazır" },
  { key: "scripted", label: "Hazırlanıyor" },
  { key: "pending", label: "Aday" },
  { key: "published", label: "Yayında" },
  { key: "rejected", label: "Elenen" },
  { key: "all", label: "Tümü" },
];
const HINT: Partial<Record<TabKey, string>> = {
  ready: "Videoyu aç, indir ve YouTube'a yükle. Yükleyince Yüklendi'ye bas; dosyalar silinir. 2 gün içinde işaretlenmeyen konu silinir.",
  scripted: "Onaylanan konular doğrulanıyor, yazılıyor, seslendiriliyor ve kurgulanıyor. Otomatik pilot sırayla tamamlar.",
  pending: "Araştırmacının bulduğu adaylar. Editör her gün en iyisini seçer; istersen sen de onaylayabilirsin.",
  rejected: "Yalnızca onay kotası dolduğu için elenen iyi konular burada kalır; Adaylara geri al ile kullanabilirsin.",
};
const IN_PROGRESS: TopicStatus[] = ["approved", "verified", "scripted"];

function TopicsInner() {
  const toast = useToast();
  const router = useRouter();
  const params = useSearchParams();
  const tab = (params.get("tab") as TabKey) || "ready";
  const [channels, setChannels] = useState<Channel[]>([]);
  const [channelId, setChannelId] = useState("all");
  const [topics, setTopics] = useState<Topic[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [focus, setFocus] = useState("");
  const [researching, setResearching] = useState(false);

  const setTab = (k: TabKey) => router.replace(`/konular?tab=${k}`, { scroll: false });

  useEffect(() => {
    api<{ channels: Channel[] }>("/api/channels").then((r) => setChannels(r.channels)).catch((e) => toast(e.message, true));
  }, [toast]);

  const load = useCallback(async () => {
    const r = await api<{ topics: Topic[]; counts: Record<string, number> }>(
      `/api/topics?channel_id=${channelId}&status=${tab === "scripted" ? "all" : tab}`,
    );
    setTopics(tab === "scripted" ? r.topics.filter((t) => IN_PROGRESS.includes(t.status)) : r.topics);
    setCounts(r.counts);
  }, [channelId, tab]);

  useEffect(() => {
    setTopics(null);
    load().catch((e) => toast(e.message, true));
  }, [load, toast]);

  const research = async () => {
    if (channelId === "all") { toast("Önce yukarıdan bir kanal seç", true); return; }
    setResearching(true);
    try {
      const r = await api<{ topics: Topic[] }>("/api/agents/research", {
        method: "POST", body: JSON.stringify({ channel_id: channelId, count: 4, focus: focus || undefined }),
      });
      toast(`${r.topics.length} aday konu eklendi`);
      setFocus("");
      setTab("pending");
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setResearching(false);
    }
  };

  const inProgress = IN_PROGRESS.reduce((n, s) => n + (counts[s] ?? 0), 0);
  const total = Object.values(counts).reduce((a, b) => a + b, 0);
  const n = (k: TabKey) => (k === "all" ? total : k === "scripted" ? inProgress : counts[k] ?? 0);
  const chOf = (id: string) => channels.find((c) => c.id === id);

  return (
    <>
      <h1>Videolar</h1>
      <p className="small muted" style={{ margin: "4px 0 16px" }}>Uzun video konuları; kanala ve duruma göre süz. Bağımsız kısa videolar Shorts sekmesinde.</p>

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
          <button key={t.key} role="tab" aria-selected={tab === t.key} className={tab === t.key ? "on" : ""} onClick={() => setTab(t.key)}>
            {t.label}{n(t.key) > 0 && <span className="n">{n(t.key)}</span>}
          </button>
        ))}
      </div>

      {HINT[tab] && <p className="xs muted" style={{ margin: "12px 2px" }}>{HINT[tab]}</p>}

      <div style={{ marginTop: HINT[tab] ? 0 : 14 }}>
        {topics === null && <div className="topics wide">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 170 }} />)}</div>}
        {topics?.length === 0 && <div className="empty"><IconList /><div>Bu sekmede konu yok.</div></div>}
        {topics && topics.length > 0 && (
          <div className="topics wide">
            {topics.map((t) => <TopicCard key={t.id} topic={t} channel={chOf(t.channel_id)} onChanged={load} />)}
          </div>
        )}
      </div>

      <section className="section card">
        <h3>Elle konu araştır</h3>
        <p className="small muted" style={{ margin: "4px 0 12px" }}>
          {channelId === "all" ? "Yukarıdan bir kanal seç; araştırmacı o kanal için 4 aday bulur." : `${chOf(channelId)?.name ?? "Kanal"} için 4 aday bulunur. Odak vermek isteğe bağlı.`}
        </p>
        <div className="row wrap">
          <input className="grow" style={{ flex: "1 1 220px" }} placeholder="Odak (ör. Süper Lig transferleri)" value={focus} onChange={(e) => setFocus(e.target.value)} />
          <button className="btn" disabled={researching || channelId === "all"} onClick={research} style={{ flex: "1 0 auto" }}>
            <IconSearch />{researching ? "Araştırılıyor…" : "Araştır"}
          </button>
        </div>
      </section>
    </>
  );
}

export default function TopicsPage() {
  return <Suspense fallback={<div className="skeleton" style={{ height: 300 }} />}><TopicsInner /></Suspense>;
}
