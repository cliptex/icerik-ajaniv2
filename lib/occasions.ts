/**
 * Özel günler: Cuma, kandiller, bayramlar, Ramazan, hicri yılbaşı.
 * Hicri tarih Intl (Ümmü'l-Kurâ takvimi) ile hesaplanır; Diyanet takvimiyle ±1 gün fark olabilir.
 * Bu yüzden her özel gün "doğrulanmalı" diye işaretlenir; short/araştırma ajanı tarihi
 * diyanet.gov.tr'den kontrol eder, tutmazsa o günün özel içeriğini üretmez.
 */

export interface Occasion {
  key: string;
  label: string;
  /** Ajana verilecek kısa açıklama */
  note: string;
  /** Hicri hesaba dayanıyorsa true: Diyanet takviminden teyit edilmeli */
  verify: boolean;
}

const HIJRI_MONTHS = [
  "Muharrem", "Safer", "Rebîülevvel", "Rebîülâhir", "Cemâziyelevvel", "Cemâziyelâhir",
  "Recep", "Şâban", "Ramazan", "Şevval", "Zilkade", "Zilhicce",
];

const fmt = new Intl.DateTimeFormat("en-u-ca-islamic-umalqura", {
  day: "numeric", month: "numeric", year: "numeric", timeZone: "Europe/Istanbul",
});

/** "YYYY-MM-DD" (İstanbul günü) → öğlen UTC anı (gün kaymasın) */
const noon = (ymd: string) => new Date(`${ymd}T09:00:00Z`);

export function hijri(ymd: string): { d: number; m: number; y: number; label: string } {
  const parts = Object.fromEntries(fmt.formatToParts(noon(ymd)).map((p) => [p.type, p.value]));
  const d = Number(parts.day), m = Number(parts.month), y = Number(parts.year);
  return { d, m, y, label: `${d} ${HIJRI_MONTHS[m - 1]} ${y}` };
}

export function addDays(ymd: string, n: number): string {
  const t = noon(ymd);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
}

/** İstanbul'a göre bugünün tarihi (UTC+3, yaz saati yok) */
export function istanbulToday(now = new Date()): string {
  return new Date(now.getTime() + 3 * 3600e3).toISOString().slice(0, 10);
}

const weekday = (ymd: string) => noon(ymd).getUTCDay(); // 0 pazar, 5 cuma

/** Verilen günün özel günleri. Kandil "gecesi" o günün akşamıdır (ertesi günün hicri tarihine bağlanır). */
export function occasionsFor(ymd: string): Occasion[] {
  const out: Occasion[] = [];
  const h = hijri(ymd);
  const next = hijri(addDays(ymd, 1));
  const add = (key: string, label: string, note: string, verify = true) => out.push({ key, label, note, verify });

  if (weekday(ymd) === 5) add("cuma", "Cuma", "Cuma günü: Hayırlı Cumalar mesajı, Cuma'nın fazileti, Kehf suresi ve salavat hatırlatması", false);

  // Kandil geceleri (akşam): ertesi günün hicri tarihi belirleyicidir
  if (next.m === 3 && next.d === 12) add("mevlid-kandili", "Mevlid Kandili", "Bu akşam Mevlid Kandili (Peygamberimizin doğumu)");
  if (weekday(ymd) === 4 && next.m === 7 && next.d <= 7) add("regaib-kandili", "Regaib Kandili", "Bu akşam Regaib Kandili (Recep'in ilk Cuma gecesi)");
  if (next.m === 7 && next.d === 27) add("mirac-kandili", "Miraç Kandili", "Bu akşam Miraç Kandili");
  if (next.m === 8 && next.d === 15) add("berat-kandili", "Berat Kandili", "Bu akşam Berat Kandili");
  if (next.m === 9 && next.d === 27) add("kadir-gecesi", "Kadir Gecesi", "Bu akşam Kadir Gecesi");

  if (h.m === 7 && h.d === 1) add("uc-aylar", "Üç Aylar başlangıcı", "Recep ayı ve Üç Aylar başlıyor");
  if (h.m === 9) add("ramazan", `Ramazan'ın ${h.d}. günü`, `Ramazan ayının ${h.d}. günü: oruç, iftar ve sahur duaları, Ramazan'a dair hadisler`);
  if (h.m === 9 && h.d >= 29 && next.m === 10) add("ramazan-arefe", "Ramazan Bayramı arifesi", "Yarın Ramazan Bayramı");
  if (h.m === 10 && h.d <= 3) add("ramazan-bayrami", `Ramazan Bayramı ${h.d}. gün`, "Bayram tebriği ve bayram sünnetleri");
  if (h.m === 12 && h.d <= 8) add("zilhicce", "Zilhicce'nin ilk on günü", "Zilhicce'nin ilk on gününün fazileti, hac");
  if (h.m === 12 && h.d === 9) add("kurban-arefe", "Kurban Bayramı arifesi", "Arefe günü: hac, Arafat, arefe orucu ve duası");
  if (h.m === 12 && h.d >= 10 && h.d <= 13) add("kurban-bayrami", `Kurban Bayramı ${h.d - 9}. gün`, "Bayram tebriği, kurbanın anlamı");
  if (h.m === 1 && h.d === 1) add("hicri-yilbasi", "Hicri yılbaşı", `Hicri ${h.y} yılı başlıyor; hicretin anlamı`);
  if (h.m === 1 && h.d === 10) add("asure", "Aşure günü", "Aşure günü ve Muharrem'in onuncu günü");

  return out;
}

/** Önümüzdeki `days` gün içindeki özel günler (uzun video planlaması için). */
export function upcomingOccasions(fromYmd: string, days = 10): { date: string; hijri: string; occasions: Occasion[] }[] {
  const out: { date: string; hijri: string; occasions: Occasion[] }[] = [];
  for (let i = 0; i <= days; i++) {
    const d = addDays(fromYmd, i);
    const occ = occasionsFor(d).filter((o) => o.key !== "ramazan" || i === 0);
    if (occ.length) out.push({ date: d, hijri: hijri(d).label, occasions: occ });
  }
  return out;
}

/** Gün ve ayı Türkçe yaz ("20 Aralık") — "tarihte bugün" serisi için */
export function trDayMonth(ymd: string): string {
  return noon(ymd).toLocaleDateString("tr-TR", { day: "numeric", month: "long", timeZone: "UTC" });
}
