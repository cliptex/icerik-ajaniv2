import { NextResponse } from "next/server";
import { advanceFor } from "@/lib/autopilot";
import { dispatchKaggleIfNeeded } from "@/lib/kaggle";
import { dispatchModalIfNeeded, modalConfigured } from "@/lib/modal";
import { cleanupProductions, cleanupShorts, cleanupTopics, purgeDrive, sendDueReminders } from "@/lib/cleanup";
import { pushAll } from "@/lib/push";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// GitHub Actions (30 dk'da bir) ve Vercel Cron çağırır. Authorization: Bearer <CRON_SECRET>
export async function GET(req: Request) {
  if (!process.env.CRON_SECRET || req.headers.get("authorization") !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ ok: false, error: "yetkisiz" }, { status: 401 });
  }
  // Temizlik + "Yüklenecek" hatırlatmaları (hızlı; hata turu durdurmasın)
  let housekeeping: string[] = [];
  try { housekeeping = [...await purgeDrive(), ...await cleanupTopics(), ...await cleanupShorts(), ...await cleanupProductions(), ...await sendDueReminders(pushAll)]; }
  catch (e) { housekeeping = [`temizlik hatası: ${(e as Error).message}`]; }
  // Bir adım ~2 dk sürebilir; 300 sn sınırını aşmamak için yeni adıma 150 sn'den sonra başlama
  const log = await advanceFor(150_000);
  // Seslendirme/video kuyruğunda iş varsa Kaggle GPU worker'ını başlat
  let kaggle: string | null = null;
  try { kaggle = modalConfigured() ? await dispatchModalIfNeeded() : await dispatchKaggleIfNeeded(); } catch (e) { kaggle = `İşçi tetikleme hatası: ${(e as Error).message}`; }
  return NextResponse.json({ ok: true, idle: log.at(-1)?.idle ?? true, kaggle, housekeeping, log });
}
