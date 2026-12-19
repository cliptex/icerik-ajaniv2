"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { api } from "./api";
import { IconHome, IconList, IconLogo, IconSettings, IconShorts } from "./Icons";

const ITEMS = [
  { href: "/", label: "Ana sayfa", Icon: IconHome },
  { href: "/konular", label: "Videolar", Icon: IconList },
  { href: "/shorts", label: "Shorts", Icon: IconShorts },
  { href: "/settings", label: "Ayarlar", Icon: IconSettings },
];

function Brand() {
  return (
    <Link href="/" className="brand">
      <span className="brand-mark"><IconLogo /></span>
      İçerik Ajanı
    </Link>
  );
}

/** Mobilde üst bar + alt sekme çubuğu; geniş ekranda yan menü. */
export default function Nav() {
  const path = usePathname();
  const [ready, setReady] = useState(0);
  const [readyShorts, setReadyShorts] = useState(0);

  useEffect(() => {
    api<{ counts: Record<string, number> }>("/api/topics?channel_id=all&status=ready")
      .then((r) => setReady(r.counts.ready ?? 0))
      .catch(() => {});
    api<{ counts: Record<string, number> }>("/api/shorts?channel_id=all&tab=none")
      .then((r) => setReadyShorts(r.counts.ready ?? 0))
      .catch(() => {});
  }, [path]);

  const on = (href: string) => (href === "/" ? path === "/" : path.startsWith(href) || (href === "/konular" && path.startsWith("/scripts")));

  return (
    <>
      <header className="topbar">
        <Brand />
        <div className="spacer" />
        {ready + readyShorts > 0 && <Link href={ready ? "/konular" : "/shorts"} className="pill accent">{ready + readyShorts} hazır</Link>}
      </header>
      <nav className="tabbar" aria-label="Ana menü">
        <div className="side-brand"><Brand /></div>
        {ITEMS.map(({ href, label, Icon }) => (
          <Link key={href} href={href} className={on(href) ? "on" : ""} aria-current={on(href) ? "page" : undefined}>
            <Icon />
            <span>{label}</span>
            {href === "/konular" && ready > 0 && <span className="badge-dot">{ready}</span>}
            {href === "/shorts" && readyShorts > 0 && <span className="badge-dot">{readyShorts}</span>}
          </Link>
        ))}
        <div className="side-foot xs muted">Enes · İçerik Ajanı v2</div>
      </nav>
    </>
  );
}
