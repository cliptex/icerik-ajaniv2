import { NextResponse } from "next/server";
import { fail, getScript } from "@/lib/http";
import { enqueueVoice, getVoiceProfile } from "@/lib/voice";

// Senaryonun eksik bölümlerini (ve shorts'larını) senin klon sesinle seslendir
export async function POST(_req: Request, { params: p }: { params: Promise<{ id: string }> }) {
  const params = await p;
  try {
    if (!(await getVoiceProfile())) return fail("Önce Ayarlar → Ses profili bölümünden sesini kaydet", 412);
    await getScript(params.id);
    const r = await enqueueVoice(params.id);
    return NextResponse.json({ ok: true, ...r });
  } catch (e) {
    return fail((e as Error).message, 500);
  }
}
