import "server-only";
import { db } from "./supabase";
import { BUCKET } from "./storage";

// Supabase Free planı depo sınırı 1 GB. Plan değişirse app_settings.storage_limit_mb ile güncellenir.
export const DEFAULT_STORAGE_LIMIT_MB = 1024;

export interface StorageUsage {
  used_bytes: number;
  limit_bytes: number;
  files: number;
  folders: { folder: string; files: number; bytes: number }[];
}

/** `media` bucket'ının toplam boyutu ve klasör kırılımı (storage_usage SQL fonksiyonu, 0023). */
export async function storageUsage(): Promise<StorageUsage> {
  const [usage, limit] = await Promise.all([
    db().rpc("storage_usage", { bucket: BUCKET }),
    db().from("app_settings").select("value").eq("key", "storage_limit_mb").maybeSingle(),
  ]);
  if (usage.error) throw new Error(`Depo boyutu okunamadı: ${usage.error.message}`);
  const u = (usage.data ?? {}) as { total_bytes?: number | string; files?: number | string; folders?: { folder: string; files: number | string; bytes: number | string }[] };
  const mb = Number(limit.data?.value ?? DEFAULT_STORAGE_LIMIT_MB);
  return {
    used_bytes: Number(u.total_bytes ?? 0),
    limit_bytes: (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_STORAGE_LIMIT_MB) * 1024 * 1024,
    files: Number(u.files ?? 0),
    folders: (u.folders ?? []).map((f) => ({ folder: f.folder, files: Number(f.files), bytes: Number(f.bytes) })),
  };
}
