"use client";

import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { IconAlert, IconCheck } from "./Icons";

export interface Status {
  env: Record<string, boolean>;
  voice_profile: boolean;
  kaggle: { key: string; status: string | null; at: string | null }[];
}

export function useStatus() {
  const [status, setStatus] = useState<Status | null>(null);
  const reload = useCallback(() => { api<Status>("/api/status").then(setStatus).catch(() => {}); }, []);
  useEffect(() => { reload(); }, [reload]);
  return { status, reload };
}

interface Item { ok: boolean; title: string; how: string; required: boolean }

function setupItems(s: Status): Item[] {
  const e = s.env;
  return [
    { ok: e.gemini || e.groq || e.anthropic, required: true, title: "Yapay zekâ anahtarı", how: "Vercel ortam değişkeni GEMINI_API_KEY (aistudio.google.com, ücretsiz)." },
    { ok: e.groq, required: false, title: "Yedek yapay zekâ (Groq)", how: "Gemini yoğunken devreye girer. console.groq.com → Vercel'e GROQ_API_KEY." },
    { ok: e.tavily, required: true, title: "Web araması (Tavily)", how: "app.tavily.com → Vercel'e TAVILY_API_KEY." },
    { ok: e.youtube_data, required: false, title: "YouTube trend analizi", how: "console.cloud.google.com → YouTube Data API v3'ü etkinleştir → Kimlik bilgileri → API anahtarı → Vercel'e YOUTUBE_API_KEY. Ücretsiz; en çok izlenen videolar haftada bir analiz edilir." },
    { ok: e.google_oauth, required: false, title: "Uzun videolar için Google Drive", how: "Ücretsiz. console.cloud.google.com → yeni proje → Google Drive API'yi etkinleştir → OAuth izin ekranı (External, yayın durumu: In production) → Kimlik bilgileri → OAuth istemci kimliği (Web uygulaması), yönlendirme adresi https://icerik-ajaniv2.vercel.app/api/youtube/callback → Vercel'e GOOGLE_CLIENT_ID ve GOOGLE_CLIENT_SECRET. Sonra ambiyans kanallarında “Google Drive bağla”." },
    { ok: e.freesound, required: false, title: "Gerçek doğa kayıtları (Freesound)", how: "freesound.org → hesap aç → freesound.org/apiv2/apply → Vercel'e FREESOUND_API_KEY. Yoksa kuş/orman sesleri sentezle yapılır (yağmur, ateş, okyanus her durumda çalışır)." },
    { ok: s.voice_profile, required: false, title: "Ses profili (eski konuşmalı kanallar)", how: "Sessiz kanallar için gerekmez." },
    { ok: e.kaggle, required: true, title: "Seslendirme ve video (Kaggle)", how: "Vercel'e KAGGLE_USERNAME ve KAGGLE_KEY (kaggle.com → Settings → API)." },
    { ok: e.pixabay, required: false, title: "Stok video (Pixabay / Pexels)", how: "Vercel'e PIXABAY_API_KEY. Yoksa videolarda yalnızca fotoğraflar kullanılır." },
    { ok: e.tmdb, required: false, title: "Dizi ve film görselleri (TMDB)", how: "themoviedb.org → Ayarlar → API → API Anahtarı → Vercel'e TMDB_API_KEY." },
    { ok: e.push, required: false, title: "Bildirimler", how: "VAPID_PUBLIC_KEY ve VAPID_PRIVATE_KEY Vercel'de tanımlı olmalı." },
  ];
}

export function SetupChecklist({ status }: { status: Status | null }) {
  if (!status) return <div className="skeleton" style={{ height: 200 }} />;
  const items = setupItems(status);
  const missing = items.filter((i) => i.required && !i.ok).length;
  const done = items.filter((i) => i.ok).length;
  return (
    <section className="card">
      <div className="row">
        <h2 className="grow">Bağlantılar</h2>
        <span className={`pill ${missing ? "warn" : "ok"}`}>{missing ? `${missing} zorunlu adım eksik` : `${done}/${items.length} hazır`}</span>
      </div>
      <ul className="checklist" style={{ marginTop: 8 }}>
        {items.map((i) => (
          <li key={i.title} className={i.ok ? "ok" : i.required ? "missing" : ""}>
            <span className="mark">{i.ok ? <IconCheck /> : i.required ? <IconAlert /> : <span className="xs">—</span>}</span>
            <div className="grow">
              <div style={{ fontWeight: 550 }}>{i.title}{!i.required && <span className="xs muted"> · isteğe bağlı</span>}</div>
              {!i.ok && <div className="small muted">{i.how}</div>}
            </div>
          </li>
        ))}
      </ul>
      {status.kaggle.length > 0 && (
        <div className="row wrap" style={{ marginTop: 10 }}>
          {status.kaggle.map((k, i) => (
            <span key={k.key} className={`pill ${k.status === "RUNNING" ? "live" : k.status === "ERROR" ? "bad" : ""}`}>
              <span className="dot" />Kaggle işçisi {i + 1}: {k.status === "RUNNING" ? "çalışıyor" : k.status === "COMPLETE" ? "boşta" : k.status === "ERROR" ? "hata" : k.status ?? "bilinmiyor"}
            </span>
          ))}
        </div>
      )}
    </section>
  );
}
