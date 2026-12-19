import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, readJson } from "@/lib/http";
import { extFromMime, signedUpload } from "@/lib/storage";

const Body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("take"), script_id: z.string().uuid(), section_index: z.number().int().min(-1), mime: z.string() }),
  z.object({ kind: z.literal("short"), short_id: z.string().uuid(), mime: z.string() }),
  z.object({ kind: z.literal("sample"), mime: z.string() }),
]);

// Dosya yolunu sunucu belirler; istemci rastgele yol yazamaz.
export const POST = handle(async (req) => {
  const b = await readJson(req, Body);
  const ext = extFromMime(b.mime);
  const ts = Date.now();
  const path =
    b.kind === "take"
      ? `takes/${b.script_id}/${b.section_index}-${ts}.${ext}`
      : b.kind === "short"
        ? `shorts/${b.short_id}/voice-${ts}.${ext}`
        : `voice-samples/${ts}.${ext}`;
  return NextResponse.json({ ok: true, ...(await signedUpload(path)) });
});
