"use client";

import { useCallback, useEffect, useState } from "react";
import Recorder from "@/components/Recorder";
import { api, mediaUrl, post } from "@/components/api";
import { IconCheck, IconChevronDown, IconMic, IconPlus, IconTrend } from "@/components/Icons";
import { NotifyButton } from "@/components/Notify";
import { SetupChecklist, useStatus } from "@/components/Setup";
import { chColor, useToast } from "@/components/ui";
import type { Channel, TrendReport } from "@/lib/types";

// Ses profili için okunacak metinler: Türkçedeki seslerin çoğunu kapsar, farklı tonlar içerir.
const SAMPLES = [
  "Merhaba, ben bu kanalın sesiyim. Bugün size pek bilinmeyen bir hikâyeyi anlatacağım. Hazırsanız başlayalım, çünkü bu hikâyenin sonu tahmin ettiğinizden çok daha şaşırtıcı.",
  "Maçın seksen yedinci dakikasıydı. Skor bir bir, tribünler nefesini tutmuştu. Top ceza sahasına yükseldi ve o an, sezonun kaderini değiştiren bir kafa vuruşu geldi. Peki bu nasıl mümkün oldu?",
  "Bin dokuz yüz yetmiş üç yılında, küçük bir köyde garip bir olay yaşandı. Kayıtlar eksik, tanıklar çelişkili. Ama elimizdeki belgeler bize bazı ipuçları veriyor. Şimdi bunlara tek tek bakalım.",
];

interface VoiceState {
  profile: { ref_paths: string[]; created_at: string; test_path?: string } | null;
  test: { status: string; error: string | null } | null;
}

export default function Settings() {
  const toast = useToast();
  const { status, reload: reloadStatus } = useStatus();
  const [channels, setChannels] = useState<Channel[]>([]);
  const [voice, setVoice] = useState<VoiceState | null>(null);
  const [testUrl, setTestUrl] = useState("");
  const [samples, setSamples] = useState<(string | null)[]>([null, null, null]);
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);

  const loadVoice = useCallback(async () => {
    const v = await api<VoiceState>("/api/voice/profile");
    setVoice(v);
    if (v.profile?.test_path) setTestUrl(await mediaUrl(v.profile.test_path).catch(() => ""));
  }, []);
  const [limit, setLimit] = useState<{ max: number; used: number } | null>(null);
  const loadChannels = useCallback(() => api<{ channels: Channel[]; limit: { max: number; used: number } }>("/api/channels")
    .then((r) => { setChannels(r.channels); setLimit(r.limit); }), []);

  // Google'dan dönüşte sonucu göster
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (!q.get("yt")) return;
    if (q.get("yt") === "ok") toast(`Drive bağlandı: ${q.get("k") ?? ""}`);
    else toast(`Drive bağlanamadı: ${q.get("m") ?? ""}`, true);
    window.history.replaceState(null, "", "/settings");
  }, [toast]);

  useEffect(() => {
    loadChannels().catch((e) => toast(e.message, true));
    loadVoice().catch(() => {});
  }, [loadChannels, loadVoice, toast]);

  const testPending = voice?.test && (voice.test.status === "queued" || voice.test.status === "rendering");
  useEffect(() => {
    if (!testPending) return;
    const t = setInterval(() => loadVoice().catch(() => {}), 20000);
    return () => clearInterval(t);
  }, [testPending, loadVoice]);

  const saveProfile = async () => {
    setBusy(true);
    try {
      await post("/api/voice/profile", { paths: samples.filter(Boolean), consent: true });
      toast("Ses profili kaydedildi; deneme sesi hazırlanıyor");
      setSamples([null, null, null]);
      await loadVoice();
      reloadStatus();
    } catch (e) {
      toast((e as Error).message, true);
    } finally {
      setBusy(false);
    }
  };

  const save = async (c: Channel, patch: Record<string, unknown>) => {
    try {
      await api(`/api/channels/${c.id}`, { method: "PATCH", body: JSON.stringify(patch) });
      await loadChannels();
      toast(`${c.name} kaydedildi`);
    } catch (e) {
      toast((e as Error).message, true);
    }
  };

  const recorded = samples.filter(Boolean).length;

  return (
    <>
      <h1>Ayarlar</h1>
      <p className="small muted" style={{ margin: "4px 0 18px" }}>Kanallar, sesin, bildirimler ve bağlantılar.</p>

      <div className="grid2" style={{ alignItems: "start" }}>
        <div className="stack" style={{ gap: 12 }}>
          <section className="card">
            <h2>Bildirimler</h2>
            <p className="small muted" style={{ margin: "6px 0 12px" }}>
              Bir videoya “Bugün yükleyeceğim” dersen akşam 19.00'da (17.00'den sonra işaretlersen 1 saat sonra) bu cihaza hatırlatma gelir; yüklemediysen ertesi sabah bir kez daha.
            </p>
            <NotifyButton block />
          </section>
          <StorageCard />
          <SetupChecklist status={status} />
        </div>

        <section className="card" id="ses">
          <div className="row">
            <IconMic width={18} height={18} />
            <h2 className="grow">Ses profili</h2>
            <span className={`pill ${voice?.profile ? "ok" : "warn"}`}>{voice?.profile ? "Kayıtlı" : "Yok"}</span>
          </div>
          <p className="small muted" style={{ margin: "6px 0 12px" }}>
            Bütün videolar bu kayıtlardan çıkarılan senin sesinle seslendirilir. Sesini değiştirmek istersen metinleri yeniden oku.
            Sessiz bir oda ve telefon mikrofonu yeterli. Harici mikrofonla aldığın kaydı "Dosya yükle" ile de ekleyebilirsin
            (wav, mp3, m4a, flac); tek dosyada 20-60 saniye net konuşma yeterli.
          </p>
          {voice?.profile && (
            <div className="card" style={{ background: "var(--bg-2)", marginBottom: 12 }}>
              <div className="small muted">{voice.profile.ref_paths.length} kayıt · {new Date(voice.profile.created_at).toLocaleDateString("tr-TR", { day: "numeric", month: "long", year: "numeric" })}</div>
              {testPending && <div className="small" style={{ color: "var(--warn)", marginTop: 4 }}>Deneme sesi hazırlanıyor…</div>}
              {voice.test?.status === "failed" && <div className="small err-text" style={{ marginTop: 4 }}>Deneme başarısız: {voice.test.error?.slice(0, 200)}</div>}
              {testUrl && <><div className="small" style={{ marginTop: 8 }}>Klon sesinle deneme</div><audio controls src={testUrl} style={{ width: "100%", marginTop: 4 }} /></>}
            </div>
          )}
          <details className="fold">
            <summary>{voice?.profile ? "Sesi yeniden kaydet" : "Sesini kaydet"}<IconChevronDown className="chev" /></summary>
            <div className="inner stack">
              {SAMPLES.map((t, i) => (
                <div key={i}>
                  <div className="row xs muted" style={{ marginBottom: 6 }}>Metin {i + 1}/3{samples[i] && <span className="pill ok" style={{ height: 20 }}><IconCheck width={12} height={12} />kaydedildi</span>}</div>
                  <div className="prompter">{t}</div>
                  <Recorder compact target={{ kind: "sample" }} existingPath={samples[i]}
                    onSaved={(path) => setSamples((s) => s.map((x, j) => (j === i ? path : x)))} />
                </div>
              ))}
              <label className="row small" style={{ alignItems: "flex-start", gap: 10 }}>
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ marginTop: 3 }} />
                Bu kayıtlardaki ses bana ait ve videolarımda kullanılmasına izin veriyorum.
              </label>
              <button className="btn primary block" disabled={busy || !consent || recorded < 1} onClick={saveProfile}>
                {busy ? "Kaydediliyor…" : `Ses profilini ${voice?.profile ? "güncelle" : "kaydet"} · ${recorded}/3`}
              </button>
              {recorded < 1 && <div className="xs muted">En az bir kayıt ekle (2-3 metin daha iyi sonuç verir).</div>}
            </div>
          </details>
        </section>
      </div>

      <section className="section">
        <div className="section-head"><h2>Kanallar</h2>{limit && <span className="xs muted">{limit.used}/{limit.max} kanal hakkı</span>}</div>
        <div className="grid2">
          {channels.map((c) => (c.settings as Record<string, unknown>)?.format
            ? <FormatChannelCard key={c.id} c={c} save={save} />
            : <ChannelCard key={c.id} c={c} save={save} onDeleted={loadChannels} />)}
          {limit && <AddChannel limit={limit} onDone={loadChannels} />}
        </div>
      </section>
    </>
  );
}


interface StorageInfo { used_bytes: number; limit_bytes: number; files: number; folders: { folder: string; files: number; bytes: number }[] }

const FOLDER_TR: Record<string, string> = {
  productions: "Üretimler (video + short)",
  shorts: "Shortlar",
  renders: "Kurgular",
  takes: "Ses çekimleri",
  "voice-samples": "Ses profili kayıtları",
};

/** 1 GB altını MB, üstünü GB olarak yazar */
function fmtSize(b: number) {
  const mb = b / 1024 / 1024;
  return mb >= 1024 ? `${(mb / 1024).toLocaleString("tr-TR", { maximumFractionDigits: 2 })} GB` : `${Math.round(mb).toLocaleString("tr-TR")} MB`;
}

/** Supabase Storage (media) doluluğu: kullanılan / sınır, klasör kırılımı */
function StorageCard() {
  const [info, setInfo] = useState<StorageInfo | null>(null);
  const [err, setErr] = useState("");
  const load = useCallback(() => api<StorageInfo>("/api/storage").then((r) => { setInfo(r); setErr(""); }).catch((e: Error) => setErr(e.message)), []);
  useEffect(() => { load(); }, [load]);

  const pct = info && info.limit_bytes > 0 ? Math.min(100, (info.used_bytes / info.limit_bytes) * 100) : 0;
  const level = pct >= 90 ? "bad" : pct >= 75 ? "warn" : "ok";
  return (
    <section className="card">
      <div className="row">
        <h2 className="grow">Depo</h2>
        {info && <span className={`pill ${level}`}>%{Math.round(pct)} dolu</span>}
        <button className="btn sm ghost" onClick={() => load()}>Yenile</button>
      </div>
      {!info && !err && <div className="skeleton" style={{ height: 60, marginTop: 10 }} />}
      {err && <div className="small err-text" style={{ marginTop: 8 }}>Depo bilgisi okunamadı: {err.slice(0, 160)}</div>}
      {info && (
        <div className="stack" style={{ gap: 8, marginTop: 10 }}>
          <div className="row small">
            <b className="grow">{fmtSize(info.used_bytes)} / {fmtSize(info.limit_bytes)}</b>
            <span className="muted">{fmtSize(Math.max(0, info.limit_bytes - info.used_bytes))} boş</span>
          </div>
          <div className={`meter ${level === "ok" ? "" : level}`} role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(pct)} aria-label="Depo doluluğu">
            <i style={{ width: `${pct}%` }} />
          </div>
          {info.folders.map((f) => (
            <div key={f.folder} className="row xs muted">
              <span className="grow">{FOLDER_TR[f.folder] ?? f.folder} · {f.files} dosya</span>
              <span>{fmtSize(f.bytes)}</span>
            </div>
          ))}
          <div className="xs muted">
            {level === "ok" ? "Yüklendi işaretlediğin videoların dosyaları silinir; işaretsiz hazır shortlar 4 gün sonra kendiliğinden silinir."
              : "Depo dolmak üzere. Yüklediğin videoları “Yüklendi” olarak işaretle, dosyaları silinsin ve yer açılsın."}
          </div>
        </div>
      )}
    </section>
  );
}

const FORMAT_TR: Record<string, string> = { ambient: "Sessiz ambiyans (uzun video + short)", text_shorts: "Yazılı shorts", blocky: "3B blok animasyon shorts", quran: "Kuran tilaveti shorts (Arapça + meal)" };

/** v3 sessiz kanallar: YouTube bağlantısı, günlük adet, yayın şekli, talimat */
function FormatChannelCard({ c, save }: { c: Channel; save: (c: Channel, patch: Record<string, unknown>) => Promise<void> }) {
  const s = (c.settings ?? {}) as Record<string, unknown>;
  const ambient = s.format === "ambient";
  return (
    <section className="card stack" style={{ ["--ch" as string]: chColor(c.slug), margin: 0 }}>
      <div className="ch-head">
        <i />
        <input className="grow ch-name" defaultValue={c.name} aria-label="Kanal adı" style={{ fontWeight: 650, fontSize: 16, background: "transparent", border: 0, padding: 0 }}
          onBlur={(e) => e.target.value.trim().length >= 2 && e.target.value !== c.name && save(c, { name: e.target.value.trim() })} />
        <label className="toggle" title="Otomatik pilot">
          <input type="checkbox" defaultChecked={s.autopilot !== false} aria-label={`${c.name} otomatik pilot`}
            onChange={(e) => save(c, { settings: { autopilot: e.target.checked } })} />
          <span />
        </label>
      </div>
      <div className="xs muted" style={{ marginTop: -6 }}>{FORMAT_TR[String(s.format)] ?? String(s.format)} · otomatik pilot {s.autopilot === false ? "kapalı" : "açık"}</div>

      {ambient && <div className="xs muted">Uzun videolar Kaggle hesabında özel veri seti olarak saklanır; Üretim sayfasından indirirsin.</div>}

      <div className="row">
        {ambient && <label className="field grow">Günde uzun video
          <input type="number" inputMode="numeric" min={0} max={2} defaultValue={Number(s.daily_long ?? 1)}
            onBlur={(e) => save(c, { settings: { daily_long: Number(e.target.value) } })} />
        </label>}
        <label className="field grow">{ambient ? "Videodan short" : "Günde short"}
          <input type="number" inputMode="numeric" min={0} max={ambient ? 3 : 12} defaultValue={Number(ambient ? (s.shorts_per_long ?? 2) : (s.daily_shorts ?? 6))}
            onBlur={(e) => save(c, { settings: ambient ? { shorts_per_long: Number(e.target.value) } : { daily_shorts: Number(e.target.value) } })} />
        </label>
      </div>
      <label className="field">Kanal talimatı
        <textarea rows={4} defaultValue={String(s.guidance ?? "")} placeholder="Planlayıcı ajan buna göre üretir"
          onBlur={(e) => e.target.value !== String(s.guidance ?? "") && save(c, { settings: { guidance: e.target.value } })} />
      </label>
      {!ambient && <details className="fold" style={{ background: "var(--bg-2)" }}>
        <summary className="small">Seriler<IconChevronDown className="chev" /></summary>
        <div className="inner stack"><SeriesEditor c={c} save={save} /></div>
      </details>}
      <TrendFold c={c} />
    </section>
  );
}

function ChannelCard({ c, save, onDeleted }: { c: Channel; save: (c: Channel, patch: Record<string, unknown>) => Promise<void>; onDeleted: () => Promise<void> }) {
  const toast = useToast();
  const remove = async () => {
    const name = prompt(`Kanal tüm konu, video ve shortlarıyla silinecek. Geri alınamaz.\n\nOnaylamak için kanal adını yaz: ${c.name}`);
    if (name === null) return;
    try {
      await api(`/api/channels/${c.id}`, { method: "DELETE", body: JSON.stringify({ confirm_name: name }) });
      toast(`${c.name} silindi`);
      await onDeleted();
    } catch (e) {
      toast((e as Error).message, true);
    }
  };
  const s = (c.settings ?? {}) as Record<string, unknown>;
  const list = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);
  return (
    <section className="card stack" style={{ ["--ch" as string]: chColor(c.slug), margin: 0 }}>
      <div className="ch-head">
        <i />
        <input className="grow ch-name" defaultValue={c.name} aria-label="Kanal adı" style={{ fontWeight: 650, fontSize: 16, background: "transparent", border: 0, padding: 0 }}
          onBlur={(e) => e.target.value.trim().length >= 2 && e.target.value !== c.name && save(c, { name: e.target.value.trim() })} />
        <label className="toggle" title="Otomatik pilot">
          <input type="checkbox" defaultChecked={s.autopilot !== false} aria-label={`${c.name} otomatik pilot`}
            onChange={(e) => save(c, { settings: { autopilot: e.target.checked } })} />
          <span />
        </label>
      </div>
      <div className="xs muted" style={{ marginTop: -6 }}>Otomatik pilot {s.autopilot === false ? "kapalı" : "açık"}</div>
      <label className="field">Uzun video
        <select defaultValue={s.long_video === "manual" ? "manual" : "auto"}
          onChange={(e) => save(c, { settings: { long_video: e.target.value } })}>
          <option value="manual">Ben "Video yap" deyince (her gün sadece konu adayları gelir)</option>
          <option value="auto">Otomatik (editör seçer, video kendiliğinden hazırlanır)</option>
        </select>
      </label>
      <div className="row">
        <label className="field grow">{s.long_video === "manual" ? "Günlük video hakkı" : "Günde video"}
          <input type="number" inputMode="numeric" min={0} max={5} defaultValue={Number(s.daily_videos ?? 1)}
            onBlur={(e) => save(c, { settings: { daily_videos: Number(e.target.value) } })} />
        </label>
        <label className="field grow">Günde short
          <input type="number" inputMode="numeric" min={0} max={15} defaultValue={Number(s.daily_shorts ?? 0)}
            onBlur={(e) => save(c, { settings: { daily_shorts: Number(e.target.value) } })} />
        </label>
      </div>
      <div className="row">
        <label className="field grow">Videodan short
          <input type="number" inputMode="numeric" min={0} max={5} defaultValue={Number(s.shorts_per_video ?? 1)}
            onBlur={(e) => save(c, { settings: { shorts_per_video: Number(e.target.value) } })} />
        </label>
        <label className="field grow">Süre (dk)
          <input type="number" inputMode="numeric" min={1} max={30} defaultValue={c.target_length_min}
            onBlur={(e) => save(c, { target_length_min: Number(e.target.value) })} />
        </label>
      </div>
      <label className="field">Kanal talimatı
        <textarea rows={4} defaultValue={String(s.guidance ?? "")} placeholder="Ajanlar konuyu buna göre seçer ve yazar"
          onBlur={(e) => e.target.value !== String(s.guidance ?? "") && save(c, { settings: { guidance: e.target.value } })} />
      </label>
      <details className="fold" style={{ background: "var(--bg-2)" }}>
        <summary className="small">Ton, kitle, yasaklar, kaynaklar<IconChevronDown className="chev" /></summary>
        <div className="inner stack">
          <label className="field">Ton<textarea rows={2} defaultValue={c.tone ?? ""} onBlur={(e) => e.target.value !== (c.tone ?? "") && save(c, { tone: e.target.value })} /></label>
          <label className="field">Hedef kitle<textarea rows={2} defaultValue={c.audience ?? ""} onBlur={(e) => e.target.value !== (c.audience ?? "") && save(c, { audience: e.target.value })} /></label>
          <label className="field">Yasak konular (virgülle)<textarea rows={2} defaultValue={c.banned_topics.join(", ")} onBlur={(e) => save(c, { banned_topics: list(e.target.value) })} /></label>
          <label className="field">Öncelikli kaynaklar (virgülle)<textarea rows={2} defaultValue={c.preferred_sources.join(", ")} onBlur={(e) => save(c, { preferred_sources: list(e.target.value) })} /></label>
          <SeriesEditor c={c} save={save} />
          <label className="field">Trend aramaları — uzun video (virgülle)
            <textarea rows={2} defaultValue={((s.trend_queries as { long?: string[] } | undefined)?.long ?? []).join(", ")}
              onBlur={(e) => save(c, { settings: { trend_queries: { ...(s.trend_queries as object ?? {}), long: list(e.target.value) } } })} />
          </label>
          <label className="field">Trend aramaları — shorts (virgülle)
            <textarea rows={2} defaultValue={((s.trend_queries as { short?: string[] } | undefined)?.short ?? []).join(", ")}
              onBlur={(e) => save(c, { settings: { trend_queries: { ...(s.trend_queries as object ?? {}), short: list(e.target.value) } } })} />
          </label>
          <button className="btn sm ghost err-text" onClick={remove}>Kanalı sil</button>
        </div>
      </details>
      <TrendFold c={c} />
    </section>
  );
}

/** Short serileri: her satır "anahtar | ad | ağırlık | kısa tarif" */
function SeriesEditor({ c, save }: { c: Channel; save: (c: Channel, patch: Record<string, unknown>) => Promise<void> }) {
  const series = ((c.settings ?? {}) as { short_series?: { key: string; label: string; weight?: number; brief?: string }[] }).short_series ?? [];
  const text = series.map((x) => [x.key, x.label, x.weight ?? 1, x.brief ?? ""].join(" | ")).join("\n");
  const parse = (v: string) => v.split("\n").map((l) => l.split("|").map((p) => p.trim())).filter((p) => p[0] && p[1])
    .map(([key, label, w, brief]) => ({ key: key.toLocaleLowerCase("tr").replace(/\s+/g, "-"), label, weight: Math.max(1, Math.min(5, Number(w) || 1)), brief: brief ?? "" }));
  return (
    <label className="field">Short serileri (her satır: anahtar | ad | ağırlık 1-5 | tarif)
      <textarea rows={6} defaultValue={text} style={{ fontSize: 13 }}
        onBlur={(e) => e.target.value !== text && save(c, { settings: { short_series: parse(e.target.value) } })} />
    </label>
  );
}

function TrendFold({ c }: { c: Channel }) {
  const toast = useToast();
  const [data, setData] = useState<{ long: TrendReport | null; short: TrendReport | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const load = useCallback(() => api<{ long: TrendReport | null; short: TrendReport | null }>(`/api/trends?channel_id=${c.id}`).then(setData), [c.id]);
  const refresh = async (format: "long" | "short") => {
    setBusy(format);
    try { await post("/api/agents/trend", { channel_id: c.id, format }); await load(); toast("Trend analizi güncellendi"); }
    catch (e) { toast((e as Error).message, true); }
    finally { setBusy(null); }
  };
  return (
    <details className="fold" style={{ background: "var(--bg-2)" }} onToggle={(e) => (e.target as HTMLDetailsElement).open && !data && load().catch(() => {})}>
      <summary className="small"><IconTrend width={16} height={16} />YouTube trend analizi<IconChevronDown className="chev" /></summary>
      <div className="inner stack">
        {!data && <div className="skeleton" style={{ height: 80 }} />}
        {data && (["long", "short"] as const).map((f) => {
          const r = data[f];
          return (
            <div key={f} className="stack" style={{ gap: 6 }}>
              <div className="row">
                <b className="grow small">{f === "long" ? "Uzun videolar" : "Shorts"}</b>
                <span className="xs muted">{r ? new Date(r.created_at).toLocaleDateString("tr-TR") : "henüz yok"}</span>
                <button className="btn sm" disabled={!!busy} onClick={() => refresh(f)}>{busy === f ? "Analiz…" : "Yenile"}</button>
              </div>
              {r?.insights.summary && <div className="small">{r.insights.summary}</div>}
              {!!r?.insights.title_patterns?.length && <div className="xs muted">Başlık kalıpları: {r.insights.title_patterns.slice(0, 4).join(" · ")}</div>}
              {r?.videos.slice(0, 5).map((v) => (
                <a key={v.id} className="xs" href={`https://www.youtube.com/watch?v=${v.id}`} target="_blank" rel="noreferrer">
                  {v.title} — {v.views_per_day.toLocaleString("tr-TR")}/gün
                </a>
              ))}
            </div>
          );
        })}
        <div className="xs muted">Haftada bir otomatik yenilenir. Araştırma, short yazımı ve SEO bu kalıpları kullanır.</div>
      </div>
    </details>
  );
}

function AddChannel({ limit, onDone }: { limit: { max: number; used: number }; onDone: () => Promise<void> }) {
  const toast = useToast();
  const [name, setName] = useState("");
  const [niche, setNiche] = useState("");
  const [religious, setReligious] = useState(false);
  const [busy, setBusy] = useState(false);
  const full = limit.used >= limit.max;

  const add = async () => {
    setBusy(true);
    try {
      await post("/api/channels", { name, niche, religious, evergreen: true });
      toast(`${name} eklendi — talimatı ve serileri yazıp otomatik pilotu aç`);
      setName(""); setNiche("");
      await onDone();
    } catch (e) { toast((e as Error).message, true); }
    finally { setBusy(false); }
  };
  const raise = async () => {
    try { await api("/api/limits", { method: "PATCH", body: JSON.stringify({ max_channels: limit.max + 1 }) }); await onDone(); toast(`Kanal hakkı ${limit.max + 1} oldu`); }
    catch (e) { toast((e as Error).message, true); }
  };

  return (
    <section className="card stack" style={{ margin: 0 }}>
      <div className="row"><IconPlus width={18} height={18} /><h3 className="grow">Kanal ekle</h3><span className={`pill ${full ? "warn" : "ok"}`}>{limit.used}/{limit.max}</span></div>
      {full ? (
        <>
          <p className="small muted" style={{ margin: 0 }}>Kanal hakkı dolu. Yeni kanal için hakkı bir artır.</p>
          <button className="btn" onClick={raise}>Kanal hakkını {limit.max + 1} yap</button>
        </>
      ) : (
        <>
          <label className="field">Kanal adı<input value={name} onChange={(e) => setName(e.target.value)} placeholder="ör. Futbol Analiz" /></label>
          <label className="field">Niş<input value={niche} onChange={(e) => setNiche(e.target.value)} placeholder="ör. Süper Lig taktik analizleri" /></label>
          <label className="row small"><input type="checkbox" checked={religious} onChange={(e) => setReligious(e.target.checked)} />Dini içerik (hadis/ayet doğrulaması, kandil ve Cuma takvimi)</label>
          <button className="btn primary" disabled={busy || name.trim().length < 2 || niche.trim().length < 3} onClick={add}>{busy ? "Ekleniyor…" : "Kanalı ekle"}</button>
        </>
      )}
    </section>
  );
}
