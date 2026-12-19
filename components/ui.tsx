"use client";

import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { IconAlert, IconCheck, IconCopy } from "./Icons";

/* ── bildirim (toast) ── */
type Toast = { id: number; msg: string; err?: boolean };
const ToastCtx = createContext<(msg: string, err?: boolean) => void>(() => {});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [list, setList] = useState<Toast[]>([]);
  const seq = useRef(0);
  const push = useCallback((msg: string, err = false) => {
    const id = ++seq.current;
    setList((l) => [...l.slice(-2), { id, msg, err }]);
    setTimeout(() => setList((l) => l.filter((t) => t.id !== id)), err ? 8000 : 3200);
  }, []);
  return (
    <ToastCtx.Provider value={push}>
      {children}
      <div className="toast-wrap" aria-live="polite">
        <div className="stack" style={{ width: "100%", maxWidth: 520, alignItems: "stretch" }}>
          {list.map((t) => (
            <div key={t.id} className={`toast ${t.err ? "err" : ""}`} role={t.err ? "alert" : "status"}>
              {t.err ? <IconAlert /> : <IconCheck />}
              <span>{t.msg}</span>
            </div>
          ))}
        </div>
      </div>
    </ToastCtx.Provider>
  );
}
export const useToast = () => useContext(ToastCtx);

/* ── kopyalanabilir satır ── */
export function CopyRow({ label, value, cut, children }: { label?: string; value: string; cut?: boolean; children?: ReactNode }) {
  const [done, setDone] = useState(false);
  const toast = useToast();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setDone(true);
      setTimeout(() => setDone(false), 1600);
    } catch {
      toast("Kopyalanamadı — tarayıcı izin vermedi", true);
    }
  };
  return (
    <button type="button" className={`copy-row ${done ? "done" : ""}`} onClick={copy} aria-label={`${label ?? "Metni"} kopyala`}>
      <div className="grow">
        {label && <div className="lbl">{label}{done && " · kopyalandı"}</div>}
        {children ?? <div className={`val ${cut ? "cut" : ""}`}>{value}</div>}
      </div>
      {done ? <IconCheck /> : <IconCopy />}
    </button>
  );
}

/* ── yardımcılar ── */
export const CH_COLORS: Record<string, string> = {
  dini: "#34d399",
  tarih: "#f5b544",
  "gizem-tarih": "#f5b544",
  "dizi-film": "#38bdf8",
  "turkiye-gundem": "#fb7185",
  "futbol-spor": "#4ade80",
};
export const chColor = (slug?: string | null) => (slug && CH_COLORS[slug]) || "#8b6cff";

export function ago(iso?: string | null): string {
  if (!iso) return "";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  if (m < 1) return "az önce";
  if (m < 60) return `${m} dk önce`;
  if (m < 1440) return `${Math.round(m / 60)} sa önce`;
  return `${Math.round(m / 1440)} gün önce`;
}

export const hhmm = (iso: string) =>
  new Date(iso).toLocaleTimeString("tr-TR", { hour: "2-digit", minute: "2-digit", timeZone: "Europe/Istanbul" });

/** Sunucu notlarındaki emoji/sembol öneklerini temizler ("🤖 Editör: …" → "Editör: …"). */
export const cleanText = (s?: string | null) =>
  (s ?? "").replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}⚠✓✔■]/gu, "").replace(/\s{2,}/g, " ").trim();

export const isWarnNote = (s?: string | null) => /^\s*⚠/.test(s ?? "");
