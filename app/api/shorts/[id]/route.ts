import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/supabase";
import { fail } from "@/lib/http";
import { deleteShorts, markShortUploaded } from "@/lib/cleanup";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

const Patch = z.object({ action: z.enum(["uploaded", "delete", "retry"]) });

// PATCH: Yüklendi (dosyalar silinir) / Sil / Yeniden dene (hata sayacı sıfırlanır)
export async function PATCH(req: Request, { params: p }: Ctx) {
  const { id } = await p;
  const parsed = Patch.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return fail(parsed.error.message);
  const { data: short } = await db().from("shorts").select("id, channel_id, title, kind, status").eq("id", id).single();
  if (!short || short.kind !== "standalone") return fail("Short bulunamadı", 404);

  try {
    if (parsed.data.action === "uploaded") await markShortUploaded(id);
    else if (parsed.data.action === "delete") { await deleteShorts([short]); return NextResponse.json({ ok: true, deleted: true }); }
    else {
      const { error } = await db().from("shorts").update({ auto_errors: 0, notes: "Yeniden denenecek" }).eq("id", id);
      if (error) return fail(error.message, 500);
    }
  } catch (e) {
    return fail((e as Error).message, 500);
  }
  const { data } = await db().from("shorts").select("*").eq("id", id).single();
  return NextResponse.json({ ok: true, short: data });
}
