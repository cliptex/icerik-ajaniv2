import type { Seo } from "./types";
/**
 * YouTube paketleme kuralları — başlık/kapak denetimi ve bölüm (chapter) doğrulaması.
 * Kurallar: github.com/Jakeschincariol/youtube-agent-skill (MIT) yt-package + yt-chapters'tan uyarlandı.
 */

export interface Chapter { time: string; label: string }

export interface SeoLike {
  titles?: string[];
  description?: string;
  thumbnail_text?: string;
  chapters?: Chapter[];
  lint?: string[];
}

const DESKTOP = 60;
const MOBILE = 40;
const VAGUE = new Set(["inanılmaz", "efsane", "şok", "şoke", "çılgın", "müthiş", "harika", "akıl", "büyük", "dev", "olay"]);
const STOP = new Set(["ve", "ile", "bir", "bu", "şu", "da", "de", "mi", "mı", "mu", "mü", "için", "ne", "ki", "o", "en", "çok"]);

const lower = (s: string) => s.toLocaleLowerCase("tr-TR");
const words = (s: string) => lower(s).match(/[\p{L}\p{N}]+/gu) ?? [];

/** 2'den fazla TAMAMEN BÜYÜK kelimeyi baş harfi büyük hale getirir (spam görünümü). */
function capCaps(title: string): string {
  let caps = 0;
  return title.replace(/[\p{L}\p{N}]+/gu, (w) => {
    const isCaps = w.length > 2 && /\p{L}/u.test(w) && w === w.toLocaleUpperCase("tr-TR") && w !== lower(w);
    if (!isCaps) return w;
    caps += 1;
    if (caps <= 2) return w;
    const l = lower(w);
    return l.charAt(0).toLocaleUpperCase("tr-TR") + l.slice(1);
  });
}

function titleScore(t: string): number {
  let s = 0;
  if (t.length <= DESKTOP) s += 3; else s -= Math.ceil((t.length - DESKTOP) / 10);
  if (/\d/.test(t)) s += 1; // sayı / tarih
  if (words(t).some((w) => VAGUE.has(w))) s -= 1;
  return s;
}

/** Başlık + kapak yazısını tek paket olarak denetler; düzeltilebilenleri düzeltir, kalanları `lint`e yazar. */
export function lintSeo<T extends SeoLike>(seo: T, kind: "long" | "short"): T {
  const lint: string[] = [];
  const titles = (seo.titles ?? []).map((t) => capCaps(t.replace(/\s+/g, " ").trim())).filter(Boolean);
  // Kurala uyanlar öne: önce kısalık, sonra somutluk (sayı), sonra modelin sırası
  const ranked = titles.map((t, i) => ({ t, i, s: titleScore(t) })).sort((a, b) => b.s - a.s || a.i - b.i).map((x) => x.t);
  const top = ranked[0];
  if (top) {
    if (top.length > DESKTOP) lint.push(`Başlık ${top.length} karakter — masaüstü aramada ${DESKTOP}'tan sonrası kesilir`);
    if (words(top).some((w) => VAGUE.has(w))) lint.push("Başlıkta belirsiz sıfat var — sayı, isim ya da tarih daha güçlü");
    // Mobil akış ilk ~40 karakteri gösterir: konu (sayı/isim) o kısımda yoksa uyar
    if (top.length > MOBILE && !/[\d\p{Lu}]/u.test(top.slice(1, MOBILE))) lint.push(`Mobil akışta yalnızca ilk ${MOBILE} karakter görünür — ana vaadi öne al`);
  }

  let thumb = (seo.thumbnail_text ?? "").replace(/\s+/g, " ").trim();
  if (thumb) {
    const tw = thumb.split(" ");
    if (tw.length > 4) { thumb = tw.slice(0, 4).join(" "); lint.push("Kapak yazısı 4 kelimeye indirildi"); }
    const titleWords = new Set(words(top ?? "").filter((w) => !STOP.has(w)));
    const thumbWords = words(thumb).filter((w) => !STOP.has(w));
    if (thumbWords.length && thumbWords.every((w) => titleWords.has(w))) {
      lint.push("Kapak yazısı başlığı tekrar ediyor — farklı kelimelerle aynı vaadi vermeli");
    }
    thumb = thumb.toLocaleUpperCase("tr-TR");
  }

  // Açıklamadaki elle yazılmış zaman damgalarını çıkar: bölümler gerçek sürelerle ayrıca eklenir
  const description = kind === "long"
    ? (seo.description ?? "").split("\n").filter((l) => !/^\s*\(?\d{1,2}:\d{2}(:\d{2})?\)?\s*[-–—:]?\s*\S/.test(l)).join("\n").replace(/\n{3,}/g, "\n\n").trim()
    : seo.description;

  return { ...seo, titles: ranked, thumbnail_text: thumb || seo.thumbnail_text, description, lint };
}

const toSec = (t: string) => t.split(":").map(Number).reduce((a, b) => a * 60 + b, 0);
export const mmss = (sec: number) => {
  const t = Math.max(0, Math.round(sec)); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = t % 60;
  return h ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
};

/**
 * YouTube'un bölüm kuralları: ilk 00:00, en az 3 bölüm, her biri en az 10 sn.
 * Kısa bölümler bir öncekine katılır; kural sağlanamazsa boş döner (geçersiz liste hiç render edilmez).
 */
export function validChapters(list: Chapter[] | undefined, totalSec?: number): Chapter[] {
  const items = (list ?? [])
    .map((c) => ({ sec: toSec(c.time), label: c.label.trim() }))
    .filter((c) => Number.isFinite(c.sec) && c.label)
    .sort((a, b) => a.sec - b.sec);
  if (!items.length) return [];
  items[0].sec = 0;
  const out: { sec: number; label: string }[] = [];
  for (const c of items) {
    if (out.length && c.sec - out[out.length - 1].sec < 10) continue; // önceki bölüme kat
    out.push(c);
  }
  if (totalSec && out.length && totalSec - out[out.length - 1].sec < 10) out.pop();
  return out.length >= 3 ? out.map((c) => ({ time: mmss(c.sec), label: c.label })) : [];
}


type Credit = { title: string; author: string; license: string; source: string };

/** YouTube'a yapıştırılacak son açıklama: metin + bölümler + hashtag + görsel atıfları. */
export function buildDescription(seo: Partial<Seo> | null | undefined, isShort: boolean, durationSec?: number | null): string {
  if (!seo) return "";
  const chapters = isShort ? [] : validChapters(seo.chapters, durationSec ?? undefined);
  const credits = ((seo as { image_credits?: Credit[] }).image_credits ?? []).slice(0, 25);
  return [
    seo.description ?? "",
    chapters.length ? "\n" + chapters.map((c) => `${c.time} ${c.label}`).join("\n") : "",
    seo.hashtags?.length ? "\n" + seo.hashtags.join(" ") : "",
    "\nStok görüntüler: Pexels / Pixabay",
    // Wikimedia Commons lisansları (CC BY / BY-SA) atıf ister: eser adı, yazar, lisans, kaynak
    credits.length ? "Fotoğraflar:\n" + credits.map((c) => `• ${c.title} — ${c.author} (${c.license}) ${c.source}`).join("\n") : "",
  ].filter(Boolean).join("\n").slice(0, 4900);
}
