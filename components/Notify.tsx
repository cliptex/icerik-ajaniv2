"use client";

import { useEffect, useState } from "react";
import { api } from "./api";
import { IconBell, IconCheck } from "./Icons";
import { useToast } from "./ui";

/** Bu cihazı "Bugün yükleyeceğim" hatırlatmalarına abone eder (Web Push). */
export function NotifyButton({ block }: { block?: boolean }) {
  const [state, setState] = useState<"idle" | "on" | "busy" | "na">("idle");
  const toast = useToast();

  useEffect(() => {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) { setState("na"); return; }
    if (Notification.permission === "granted") {
      navigator.serviceWorker.getRegistration("/sw.js")
        .then((r) => r?.pushManager.getSubscription())
        .then((s) => s && setState("on"))
        .catch(() => {});
    }
  }, []);

  const enable = async () => {
    setState("busy");
    try {
      const { configured, key } = await api<{ configured: boolean; key: string | null }>("/api/push/key");
      if (!configured || !key) throw new Error("Sunucuda bildirim anahtarı tanımlı değil");
      if ((await Notification.requestPermission()) !== "granted") throw new Error("Bildirim izni verilmedi");
      const reg = await navigator.serviceWorker.register("/sw.js");
      await navigator.serviceWorker.ready;
      const raw = atob(key.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (key.length % 4)) % 4));
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: Uint8Array.from(raw, (c) => c.charCodeAt(0)) });
      await api("/api/push/subscribe", { method: "POST", body: JSON.stringify(sub.toJSON()) });
      setState("on");
      toast("Bildirimler açıldı — deneme bildirimi gönderildi");
    } catch (e) {
      const ios = /iphone|ipad/i.test(navigator.userAgent);
      toast((e as Error).message + (ios ? " · iPhone'da önce Paylaş → Ana Ekrana Ekle ile aç" : ""), true);
      setState("idle");
    }
  };

  if (state === "na") {
    const ios = typeof navigator !== "undefined" && /iphone|ipad/i.test(navigator.userAgent);
    return ios ? <span className="xs muted">Bildirim için: Paylaş → Ana Ekrana Ekle</span> : null;
  }
  return (
    <button className={`btn ${block ? "block" : ""} ${state === "on" ? "ghost" : ""}`} disabled={state === "busy" || state === "on"} onClick={enable}>
      {state === "on" ? <IconCheck /> : <IconBell />}
      {state === "on" ? "Bildirimler açık" : state === "busy" ? "Açılıyor…" : "Hatırlatmaları aç"}
    </button>
  );
}
