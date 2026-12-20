"use client";

import { useEffect, useRef, useState } from "react";
import { mediaUrl, uploadSigned } from "./api";
import { IconCheck, IconMic, IconUpload } from "./Icons";

const MIME_BY_EXT: Record<string, string> = {
  wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", flac: "audio/flac",
  ogg: "audio/ogg", opus: "audio/ogg", webm: "audio/webm",
};

function pickMime() {
  if (typeof MediaRecorder === "undefined") return "";
  for (const m of ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"]) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return "";
}

/**
 * Tarayıcıdan ses kaydı ya da hazır ses dosyası: Kaydet/Dosya yükle → Dinle → Bunu kullan (Storage'a yükler).
 * `target`: /api/media/upload-url gövdesi (kind + id'ler).
 */
export default function Recorder({
  target,
  existingPath,
  onSaved,
  compact,
}: {
  target: Record<string, unknown>;
  existingPath?: string | null;
  onSaved: (path: string, durationSec: number) => Promise<void> | void;
  compact?: boolean;
}) {
  const [state, setState] = useState<"idle" | "rec" | "review" | "saving">("idle");
  const [blob, setBlob] = useState<Blob | null>(null);
  const [preview, setPreview] = useState<string>("");
  const [existingUrl, setExistingUrl] = useState("");
  const [secs, setSecs] = useState(0);
  const [err, setErr] = useState("");
  const rec = useRef<MediaRecorder | null>(null);
  const startedAt = useRef(0);
  const durRef = useRef(0);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const fileInput = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    setExistingUrl("");
    if (existingPath) mediaUrl(existingPath).then(setExistingUrl).catch(() => {});
  }, [existingPath]);

  useEffect(() => () => clearInterval(timer.current), []);

  async function start() {
    setErr("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      const mime = pickMime();
      const r = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : undefined);
      const chunks: BlobPart[] = [];
      r.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      r.onstop = () => {
        stream.getTracks().forEach((t) => t.stop());
        const b = new Blob(chunks, { type: r.mimeType || mime || "audio/webm" });
        setBlob(b);
        setPreview(URL.createObjectURL(b));
        setState("review");
      };
      r.start(1000);
      rec.current = r;
      startedAt.current = Date.now();
      setSecs(0);
      timer.current = setInterval(() => setSecs(Math.round((Date.now() - startedAt.current) / 1000)), 500);
      setState("rec");
    } catch (e) {
      setErr("Mikrofon izni verilmedi: " + (e as Error).message);
    }
  }

  /** Hazır ses dosyası seç (harici mikrofonla alınmış kayıt): dinlenir, sonra "Bunu kullan" ile yüklenir. */
  async function pickFile(f: File | undefined) {
    setErr("");
    if (!f) return;
    if (f.size > 45 * 1024 * 1024) { setErr("Dosya 45 MB'tan büyük. Daha kısa bir kayıt ya da mp3/m4a seç."); return; }
    const type = f.type || MIME_BY_EXT[f.name.split(".").pop()?.toLowerCase() ?? ""] || "application/octet-stream";
    const b = f.type ? f : new Blob([f], { type });
    const url = URL.createObjectURL(b);
    durRef.current = await new Promise<number>((resolve) => {
      const a = new Audio();
      a.preload = "metadata";
      a.onloadedmetadata = () => resolve(Number.isFinite(a.duration) ? a.duration : 0);
      a.onerror = () => resolve(0); // tarayıcı çözemese de worker (ffmpeg) okuyabilir
      a.src = url;
    });
    setBlob(b);
    setPreview(url);
    setState("review");
  }

  function stop() {
    clearInterval(timer.current);
    durRef.current = (Date.now() - startedAt.current) / 1000;
    rec.current?.stop();
  }

  async function save() {
    if (!blob) return;
    setState("saving");
    try {
      const path = await uploadSigned(target, blob);
      await onSaved(path, Math.round(durRef.current * 100) / 100);
      setBlob(null);
      setPreview("");
      setState("idle");
    } catch (e) {
      setErr((e as Error).message);
      setState("review");
    }
  }

  return (
    <div className="recorder">
      {state === "idle" && (
        <>
          <button className="btn sm rec" onClick={start}><IconMic />{existingPath ? "Yeniden kaydet" : "Kaydet"}</button>
          <button className="btn sm" onClick={() => fileInput.current?.click()}><IconUpload />Dosya yükle</button>
          <input ref={fileInput} type="file" accept="audio/*,.wav,.mp3,.m4a,.aac,.flac,.ogg,.opus,.webm" hidden
            onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
          {existingUrl && <audio controls src={existingUrl} preload="none" style={compact ? { height: 34 } : undefined} />}
        </>
      )}
      {state === "rec" && <button className="btn sm rec on" onClick={stop}>Durdur · {secs} sn</button>}
      {(state === "review" || state === "saving") && (
        <>
          <audio controls src={preview} />
          <button className="btn sm primary" disabled={state === "saving"} onClick={save}><IconCheck />{state === "saving" ? "Yükleniyor…" : "Bunu kullan"}</button>
          <button className="btn sm ghost" disabled={state === "saving"} onClick={() => { setBlob(null); setPreview(""); setState("idle"); }}>Sil</button>
        </>
      )}
      {err && <div className="small err-text" style={{ width: "100%" }}>{err}</div>}
    </div>
  );
}
