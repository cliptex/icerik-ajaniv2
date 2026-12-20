import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, HttpError, readJson, getChannel } from "@/lib/http";
import { formatOf, hasYoutube, stepAmbientPlan, stepTextShorts } from "@/lib/production";

export const runtime = "nodejs";
export const maxDuration = 300;

const Body = z.object({ channel_id: z.string().uuid(), count: z.number().int().min(1).max(4).default(2) });

// Elle üretim: yarın için plan yazar, işçi sırayla kurgular ve yükler
export const POST = handle(async (req) => {
  const b = await readJson(req, Body);
  const channel = await getChannel(b.channel_id);
  const fmt = formatOf(channel);
  if (!fmt) throw new HttpError("Bu kanal sessiz kanal formatında değil", 409);
  const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
  if (fmt === "ambient") {
    if (!(await hasYoutube(channel.id))) throw new HttpError("Önce bu kanala YouTube bağla (uzun videolar doğrudan YouTube'a yüklenir)", 409);
    const r = await stepAmbientPlan(channel.id, tomorrow, Math.min(b.count, 2));
    return NextResponse.json({ ok: true, created: r.created.length });
  }
  const r = await stepTextShorts(channel.id, tomorrow, b.count);
  return NextResponse.json({ ok: true, created: r.created.length });
});
