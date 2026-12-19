"""
Türkçe metin normalleştirme: rakamları okunuşlarına çevirir (TTS yalnızca kelime okuyabildiği için).
Altyazılar orijinal metinden üretilir; bu dönüşüm sadece seslendirmeye gider.

Örnekler:
  "2026'da"       → "iki bin yirmi altıda"
  "9. sıradaki"   → "dokuzuncu sıradaki"
  "1'inci"        → "birinci"
  "%15,5"         → "yüzde on beş virgül beş"
  "1.250.000 TL"  → "bir milyon iki yüz elli bin lira"
  "12.12.2026"    → "on iki Aralık iki bin yirmi altı"
  "21:30"         → "yirmi bir otuz"
  "3-1"           → "üç bir"
"""
import re

ONES = ["", "bir", "iki", "üç", "dört", "beş", "altı", "yedi", "sekiz", "dokuz"]
TENS = ["", "on", "yirmi", "otuz", "kırk", "elli", "altmış", "yetmiş", "seksen", "doksan"]
SCALES = [(10**12, "trilyon"), (10**9, "milyar"), (10**6, "milyon"), (1000, "bin")]
MONTHS = ["", "Ocak", "Şubat", "Mart", "Nisan", "Mayıs", "Haziran", "Temmuz",
          "Ağustos", "Eylül", "Ekim", "Kasım", "Aralık"]
CURRENCY = {"₺": "lira", "TL": "lira", "$": "dolar", "€": "euro", "£": "sterlin"}

VOWELS = "aeıioöuü"
BACK = "aıou"


def _below_1000(n: int) -> list[str]:
    words = []
    h, rest = divmod(n, 100)
    if h:
        words += ([] if h == 1 else [ONES[h]]) + ["yüz"]
    t, o = divmod(rest, 10)
    if t:
        words.append(TENS[t])
    if o:
        words.append(ONES[o])
    return words


def number_words(n: int) -> str:
    if n == 0:
        return "sıfır"
    if n < 0:
        return "eksi " + number_words(-n)
    words = []
    for value, name in SCALES:
        q, n = divmod(n, value)
        if q:
            # "bin" tek başına söylenir ("bir bin" değil); milyon/milyar için "bir milyon"
            words += ([] if (q == 1 and name == "bin") else _below_1000(q) if q < 1000 else number_words(q).split()) + [name]
    words += _below_1000(n)
    return " ".join(words)


def _last_vowel(word: str) -> str:
    for ch in reversed(word):
        if ch in VOWELS:
            return ch
    return "e"


def _ordinal_suffix(word: str) -> str:
    v = _last_vowel(word)
    harm = {"a": "ı", "ı": "ı", "e": "i", "i": "i", "o": "u", "u": "u", "ö": "ü", "ü": "ü"}[v]
    return ("nc" + harm) if word[-1] in VOWELS else (harm + "nc" + harm)


def ordinal_words(n: int) -> str:
    words = number_words(n).split()
    last = words[-1]
    if last == "dört":
        last = "dörd"  # dördüncü
    words[-1] = last + _ordinal_suffix(words[-1])
    return " ".join(words)


def _to_int(s: str) -> int:
    return int(s.replace(".", ""))


def _decimal_words(int_part: str, frac: str) -> str:
    w = number_words(_to_int(int_part))
    if frac:
        # "2,05" → "iki virgül sıfır beş"
        lead = len(frac) - len(frac.lstrip("0"))
        tail = frac.lstrip("0")
        w += " virgül " + " ".join(["sıfır"] * lead + ([number_words(int(tail))] if tail else []))
    return w


# 1.250.000 / 2,5 / 2.5 (tek basamaklı ondalık İngilizce yazım) / 2026
NUM = r"(\d{1,3}(?:\.\d{3})+|\d+)(?:[,.](\d+))?"
APOS = "['’]"


ABBREV = [
    (r"\bM\.\s?Ö\.", "milattan önce"), (r"\bM\.\s?S\.", "milattan sonra"),
    (r"\bvb\.", "ve benzeri"), (r"\bvs\.", "vesaire"), (r"\byy\.", "yüzyıl"),
    (r"\bHz\.", "Hazreti"), (r"\bProf\.", "Profesör"), (r"\bDoç\.", "Doçent"), (r"\bDr\.", "Doktor"),
    (r"\bkm²", "kilometrekare"), (r"\bm²", "metrekare"), (r"\bkm/sa?\b", "kilometre hızla"),
    (r"\bkm\b", "kilometre"), (r"\bkg\b", "kilogram"), (r"\bcm\b", "santimetre"), (r"\bmm\b", "milimetre"),
    (r"°\s?C\b", " derece"), (r"°", " derece"),
]

# Noktalı sıra sayısından sonra büyük harfle gelebilen yaygın kelimeler ("2. Dünya Savaşı", "III. Selim")
ORDINAL_NEXT = (
    "Dünya|Lig|Hafta|Tur|Yüzyıl|Sezon|Dönem|Bölüm|Sınıf|Kat|Ordu|Kolordu|Meclis|Haçlı|Kuşatma|Yıl|Viyana|"
    "Selim|Murat|Murad|Mehmet|Mehmed|Ahmet|Ahmed|Mahmut|Mahmud|Bayezid|Beyazıt|Süleyman|Osman|Mustafa|"
    "Abdülhamid|Abdülhamit|Abdülmecid|Abdülaziz|Orhan|İbrahim|Selim|Louis|Napolyon|Katerina|Petro|Frederick|"
    "Wilhelm|Henry|Elizabeth|Charles|Karl|George|Ramses|Constantinus|Justinianus|Leo|Kiril|Bölge|Etap|Maç"
)
UNIT_AFTER_RANGE = (
    "yıl|yaş|gün|ay|hafta|saat|dakika|saniye|kişi|bin|milyon|milyar|metre|kilometre|derece|kat|yüzyıl|"
    "asır|kez|defa|maç|gol|puan|sezon|takım|ülke|santimetre|kilogram|ton|lira|dolar|euro"
)
ROMAN = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100, "D": 500, "M": 1000}
FRACTIONS = {(1, 2): "yarı", (1, 4): "çeyrek", (3, 4): "dörtte üç"}


def roman_to_int(s: str) -> int:
    total, prev = 0, 0
    for ch in reversed(s):
        v = ROMAN[ch]
        total = total - v if v < prev else total + v
        prev = max(prev, v)
    return total


def normalize_tr(text: str) -> str:
    for pat, rep in ABBREV:
        text = re.sub(pat, rep, text)

    # Romen rakamıyla sıra: "XVI. yüzyıl", "III. Selim", "I. Dünya Savaşı"
    def roman(m):
        n = roman_to_int(m.group(1))
        return ordinal_words(n) + " " if 0 < n < 4000 else m.group(0)
    text = re.sub(r"\b([IVXLCDM]{2,})\.\s+(?=\w)", roman, text)
    text = re.sub(r"\b(I|V|X)\.\s+(?=[A-ZÇĞİÖŞÜ][a-zçğıöşü])", roman, text)
    # Romen rakamı + "yüzyıl" (noktasız): "XVI yüzyıl"
    text = re.sub(r"\b([IVXLC]{1,7})\s+(?=yüzyıl|asır)", roman, text)

    # tarih: 12.12.2026 veya 12/12/2026
    def date(m):
        d, mo, y = int(m.group(1)), int(m.group(2)), m.group(3)
        if not (1 <= d <= 31 and 1 <= mo <= 12):
            return m.group(0)
        return f"{number_words(d)} {MONTHS[mo]} {number_words(int(y))}"
    text = re.sub(r"\b(\d{1,2})[./](\d{1,2})[./](\d{4})\b", date, text)

    # kesir: "1/4 final" → "çeyrek final", "3/4" → "dörtte üç", "2/3" → "üçte iki"
    def frac(m):
        a, b = int(m.group(1)), int(m.group(2))
        if b == 0:
            return m.group(0)
        if (a, b) in FRACTIONS:
            return FRACTIONS[(a, b)]
        den = number_words(b)
        loc = "de" if _last_vowel(den) in "eiöü" else "da"
        if den.endswith(("ç", "f", "h", "k", "p", "s", "ş", "t")):
            loc = loc.replace("d", "t")
        return f"{den}{loc} {number_words(a)}"
    # kesirden sonraki ek ("2/3'ü") okunuşa uymadığı için atılır
    text = re.sub(r"\b(\d{1,2})/(\d{1,2})\b(?!/)(?:" + APOS + r"[a-zçğıöşü]+)?", frac, text)

    # saat: 21:30, 21:30'da
    text = re.sub(r"\b([01]?\d|2[0-3]):([0-5]\d)\b(?:" + APOS + r"([a-zçğıöşü]+))?",
                  lambda m: (number_words(int(m.group(1))) + " " + (
                      "" if m.group(2) == "00" else number_words(int(m.group(2))))).strip() + (m.group(3) or ""),
                  text)

    # yüzde: %15 / % 15,5 / %15'lik / 15% (İngilizce yazım)
    text = re.sub(r"%\s?" + NUM, lambda m: "yüzde " + _decimal_words(m.group(1), m.group(2) or ""), text)
    text = re.sub(NUM + r"\s?%", lambda m: "yüzde " + _decimal_words(m.group(1), m.group(2) or ""), text)

    # para birimi önde: ₺1.500 / $20 / €5
    def cur_front(m):
        return _decimal_words(m.group(2), m.group(3) or "") + " " + CURRENCY[m.group(1)]
    text = re.sub(r"([₺$€£])\s?" + NUM, cur_front, text)
    # para birimi arkada: 1.500 TL / 20$ / 5 €
    text = re.sub(NUM + r"\s?(TL|₺|\$|€|£)(?![A-Za-zÇĞİÖŞÜçğıöşü])",
                  lambda m: _decimal_words(m.group(1), m.group(2) or "") + " " + CURRENCY[m.group(3)], text)

    # eksi: "-5 derece", "−12" (kelime ya da boşluktan sonra gelen eksi işareti)
    text = re.sub(r"(?:(?<=\s)|^)[-−](\d+)", lambda m: "eksi " + number_words(int(m.group(1))), text)

    # aralık / skor: "10-15 yıl" → "on ile on beş yıl", "3-1" → "üç bir", "2024-2025" → "iki bin yirmi dört, iki bin yirmi beş"
    def rng(m):
        a, b, after = m.group(1), m.group(2), m.group(3) or ""
        if len(a) == 4:
            sep = ", "                      # yıl aralığı: "2024-2025 sezonu"
        elif re.match(r"\s*(?:" + UNIT_AFTER_RANGE + r")", after):
            sep = " ile "                   # "10-15 yıl"
        else:
            sep = " "
        return number_words(int(a)) + sep + number_words(int(b)) + after
    text = re.sub(r"\b(\d{1,4})\s?[-–]\s?(\d{1,4})\b(\s+\w+)?", rng, text)

    # sıra sayısı, kesme işaretiyle: 1'inci, 9’uncu, 3'üncü, 2'nci
    text = re.sub(r"(\d+)" + APOS + r"(?:[ıiuü]?nc[ıiuü])", lambda m: ordinal_words(int(m.group(1))), text)

    # sıra sayısı, noktayla: "9. sıradaki", "2. Dünya Savaşı", "3. Selim"
    text = re.sub(r"\b(\d{1,4})\.\s+(?=[a-zçğıöşü]|(?:" + ORDINAL_NEXT + r")\b)",
                  lambda m: ordinal_words(int(m.group(1))) + " ", text)

    # ek alan sayı: 2026'da → iki bin yirmi altıda, 1990'larda → bin dokuz yüz doksanlarda
    text = re.sub(NUM + APOS + r"([A-Za-zÇĞİÖŞÜçğıöşü]+)",
                  lambda m: _decimal_words(m.group(1), m.group(2) or "") + m.group(3), text)

    # kalan sayılar (ondalık virgül dahil; "1.250" binlik ayraç, "2.5" ondalık)
    text = re.sub(r"(?<![\w])" + NUM + r"(?![\w])",
                  lambda m: _decimal_words(m.group(1), m.group(2) or ""), text)
    # harfe yapışık sayı: U21, COVID-19 → boşlukla ayır
    text = re.sub(r"\d+", lambda m: " " + number_words(int(m.group(0))) + " ", text)
    # kalan para birimi sembolleri: "2,5 milyon €" → "... milyon euro"
    text = re.sub(r"\s?([₺$€£])", lambda m: " " + CURRENCY[m.group(1)], text)
    text = re.sub(r"\bTL\b", "lira", text)
    text = text.replace("%", " yüzde ")
    return re.sub(r"[ \t]{2,}", " ", text).strip()


if __name__ == "__main__":
    import sys
    print(normalize_tr(" ".join(sys.argv[1:])))
