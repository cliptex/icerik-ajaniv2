export async function api<T = Record<string, unknown>>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
  });
  const json = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || json.ok === false) throw new Error(json.error || `HTTP ${res.status}`);
  return json as T;
}

export const post = <T = Record<string, unknown>>(url: string, body: unknown = {}) =>
  api<T>(url, { method: "POST", body: JSON.stringify(body) });

/** Dosyayı imzalı URL ile doğrudan Supabase Storage'a yükler. */
export async function uploadSigned(
  target: Record<string, unknown>,
  blob: Blob
): Promise<string> {
  const { url, path } = await post<{ url: string; path: string }>("/api/media/upload-url", {
    ...target,
    mime: blob.type || "audio/webm",
  });
  const r = await fetch(url, {
    method: "PUT",
    headers: { "Content-Type": blob.type || "application/octet-stream", "x-upsert": "true" },
    body: blob,
  });
  if (!r.ok) throw new Error(`Yükleme hatası ${r.status}: ${(await r.text()).slice(0, 200)}`);
  return path;
}

export async function mediaUrl(path: string, download?: string) {
  const q = new URLSearchParams({ path, ...(download ? { download } : {}) });
  const { url } = await api<{ url: string }>(`/api/media/url?${q}`);
  return url;
}
