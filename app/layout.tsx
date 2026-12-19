import "./globals.css";
import type { Metadata, Viewport } from "next";
import Nav from "@/components/Nav";
import { ToastProvider } from "@/components/ui";

export const metadata: Metadata = {
  title: "İçerik Ajanı",
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icon.svg", apple: "/icon.svg" },
  appleWebApp: { capable: true, title: "İçerik Ajanı", statusBarStyle: "black-translucent" },
};

export const viewport: Viewport = { themeColor: "#07080c", width: "device-width", initialScale: 1, viewportFit: "cover" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="tr">
      <body>
        <ToastProvider>
          <div className="app">
            <Nav />
            <main className="content">{children}</main>
          </div>
        </ToastProvider>
      </body>
    </html>
  );
}
