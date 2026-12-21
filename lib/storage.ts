import "server-only";
import { db } from "./supabase";
import { HttpError } from "./http";

export const BUCKET = "media";
const ALLOWED_PREFIXES = ["takes/", "shorts/", "renders/", "voice-samples/"];
// v3 üretimleri yalnızca işçi yazar; panel sadece okur (indirme/önizleme)
const READ_ONLY_PREFIXES = ["productions/"];

export function assertPath(path: string, mode: "read" | "write" = "write") {
  const allowed = mode === "read" ? [...ALLOWED_PREFIXES, ...READ_ONLY_PREFIXES] : ALLOWED_PREFIXES;
  if (!allowed.some((p) => path.startsWith(p)) || path.includes("..")) {
    throw new HttpError("Geçersiz dosya yolu", 400);
  }
}

/** Tarayıcının doğrudan Supabase Storage'a yükleyebilmesi için imzalı URL (Vercel 4.5MB gövde limitini aşmak için). */
export async function signedUpload(path: string) {
  assertPath(path);
  const { data, error } = await db().storage.from(BUCKET).createSignedUploadUrl(path, { upsert: true });
  if (error || !data) throw new Error(error?.message || "upload url alınamadı");
  return { path, url: data.signedUrl, token: data.token };
}

export async function signedDownload(path: string, expiresSec = 3600, download?: string) {
  assertPath(path, "read");
  const { data, error } = await db()
    .storage.from(BUCKET)
    .createSignedUrl(path, expiresSec, download ? { download } : undefined);
  if (error || !data) throw new Error(error?.message || "indirme url'si alınamadı");
  return data.signedUrl;
}

export async function uploadBuffer(path: string, body: ArrayBuffer | Buffer, contentType: string) {
  assertPath(path);
  const { error } = await db().storage.from(BUCKET).upload(path, body, { contentType, upsert: true });
  if (error) throw new Error(error.message);
  return path;
}

export async function downloadBuffer(path: string): Promise<Blob> {
  assertPath(path);
  const { data, error } = await db().storage.from(BUCKET).download(path);
  if (error || !data) throw new Error(error?.message || "dosya indirilemedi");
  return data;
}

export async function removeFiles(paths: string[]) {
  const ok = paths.filter(Boolean);
  if (ok.length) await db().storage.from(BUCKET).remove(ok);
}

export function extFromMime(mime: string) {
  if (mime.includes("webm")) return "webm";
  if (mime.includes("mp4") || mime.includes("aac") || mime.includes("m4a")) return "m4a";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("flac")) return "flac";
  return "bin";
}
