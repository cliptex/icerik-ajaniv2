import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { getScript, getShort, handle, HttpError, readJson } from "@/lib/http";
import { kickWorker } from "@/lib/worker";

const Body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("long"), script_id: z.string().uuid() }),
  z.object({ kind: z.literal("short"), short_id: z.string().uuid() }),
]);

// Video render işini kuyruğa ekler (GitHub Actions worker işler)
export const POST = handle(async (req) => {
  const b = await readJson(req, Body);

  if (b.kind === "long") {
    const script = await getScript(b.script_id);
    const { data: takes } = await db().from("voice_takes").select("section_index").eq("script_id", script.id);
    const have = new Set((takes ?? []).map((t) => t.section_index));
    const need = [...(script.hook ? [-1] : []), ...script.sections.map((_, i) => i)];
    const missing = need.filter((i) => !have.has(i));
    if (missing.length) {
      throw new HttpError(`Sesi eksik bölümler: ${missing.map((i) => (i === -1 ? "Giriş" : i + 1)).join(", ")}`, 409);
    }
    if (!script.visual_plan?.length) throw new HttpError("Önce görsel planı oluştur", 409);
  } else {
    const short = await getShort(b.short_id);
    if (!short.audio_path) throw new HttpError("Short'un ses kaydı yok", 409);
  }

  const { data: job, error } = await db()
    .from("render_jobs")
    .insert(b.kind === "long" ? { kind: "long", script_id: b.script_id } : { kind: "short", short_id: b.short_id })
    .select()
    .single();
  if (error) throw new Error(error.message);

  const kicked = await kickWorker();
  return NextResponse.json({ ok: true, job, kicked });
});
