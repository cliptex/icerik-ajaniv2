import "server-only";

/**
 * Kuran metni ve Türkçe meal: api.quran.com (Uthmani hat + Diyanet meali, çeviri id 77).
 * Metin ASLA yapay zekâdan alınmaz; ajan yalnızca sure:ayet aralığı seçer, metni buradan çekeriz.
 * Ayet sesleri işçide EveryAyah'tan iner (ayet başına mp3).
 */
const API = "https://api.quran.com/api/v4";
export const DIYANET_TRANSLATION = 77;

/** EveryAyah klasörleri: tertil (murattal), anlaşılır ve shortta tempo uygun okuyuşlar */
export const RECITERS: { folder: string; name: string }[] = [
  { folder: "Husary_128kbps", name: "Mahmoud Khalil Al-Husary" },
  { folder: "Minshawy_Murattal_128kbps", name: "Mohamed Siddiq Al-Minshawi" },
  { folder: "Abdul_Basit_Murattal_192kbps", name: "Abdul Basit Abdul Samad" },
  { folder: "Muhammad_Ayyoub_128kbps", name: "Muhammad Ayyoub" },
  { folder: "Hudhaify_128kbps", name: "Ali Al-Hudhaifi" },
  { folder: "Alafasy_128kbps", name: "Mishary Rashid Alafasy" },
];

export interface QuranVerse { key: string; ar: string; tr: string }

const clean = (t: string) => t.replace(/<sup[^>]*>.*?<\/sup>/g, "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

async function get<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: { Accept: "application/json" }, cache: "no-store" });
  if (!r.ok) throw new Error(`quran.com ${r.status}: ${url}`);
  return r.json() as Promise<T>;
}

export async function chapterInfo(surah: number): Promise<{ name: string; ar: string; count: number }> {
  const j = await get<{ chapter: { name_simple: string; name_arabic: string; verses_count: number; translated_name?: { name: string } } }>(
    `${API}/chapters/${surah}?language=tr`);
  return { name: j.chapter.translated_name?.name || j.chapter.name_simple, ar: j.chapter.name_arabic, count: j.chapter.verses_count };
}

/** surah:from-to aralığını Uthmani metin + Diyanet meali ile getirir */
export async function fetchVerses(surah: number, from: number, to: number): Promise<QuranVerse[]> {
  const out: QuranVerse[] = [];
  for (let a = from; a <= to; a++) {
    const j = await get<{ verse: { verse_key: string; text_uthmani: string; translations?: { text: string }[] } }>(
      `${API}/verses/by_key/${surah}:${a}?translations=${DIYANET_TRANSLATION}&fields=text_uthmani`);
    const tr = clean(j.verse.translations?.[0]?.text ?? "");
    if (!j.verse.text_uthmani || !tr) throw new Error(`${surah}:${a} metni ya da meali gelmedi`);
    out.push({ key: j.verse.verse_key, ar: j.verse.text_uthmani.trim(), tr });
  }
  return out;
}
