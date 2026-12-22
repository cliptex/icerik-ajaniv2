import { NextResponse } from "next/server";
import { handle } from "@/lib/http";
import { storageUsage } from "@/lib/storage-usage";

export const dynamic = "force-dynamic";

// Depo doluluğu (Ayarlar): kullanılan / sınır ve klasör kırılımı
export const GET = handle(async () => NextResponse.json({ ok: true, ...(await storageUsage()) }));
