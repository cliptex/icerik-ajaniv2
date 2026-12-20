"""
Seslendirme öncesi okunuş düzeltmesi: kısaltmalar ve yabancı isimler.

Sıra (tts.py):
  1) apply_lexicon(text, lex)  — senaryoya özel + genel sözlük (IMDb → ay em di bi, Netflix → netfliks)
  2) normalize_tr(text)        — sayılar, tarihler, Romen rakamları
  3) spell_acronyms(text)      — sözlükte olmayan BÜYÜK HARF kısaltmalar (TBMM → te be me me)

Altyazı/ekrandaki metin değişmez; yalnızca seslendirilen metin dönüştürülür.
"""
import re

# Genel sözlük: Türkçe okunuşla yazılmış. Senaryoya özel harita (LLM) ve panel ayarı bunun üstüne yazar.
BASE_LEXICON = {
    # platformlar / markalar
    "IMDb": "ay em di bi", "IMDB": "ay em di bi",
    "Netflix": "netfliks", "YouTube": "yutub", "Youtube": "yutub",
    "Disney+": "dizni plas", "Disney": "dizni", "HBO Max": "eyç bi o maks", "HBO": "eyç bi o",
    "Prime Video": "praym video", "Amazon Prime": "amazon praym", "Apple TV+": "epıl ti vi plas", "Apple": "epıl",
    "iPhone": "ayfon", "Google": "gugıl", "Microsoft": "maykrosoft", "ChatGPT": "çet ci pi ti", "OpenAI": "open ey ay",
    "Instagram": "instagram", "TikTok": "tiktok", "WhatsApp": "vatsap", "Spotify": "spotifay",
    "PlayStation": "pleysteyşın", "Xbox": "ekshboks",
    # spor
    "Champions League": "Çempiıns Lig", "Premier League": "Premiır Lig", "Europa League": "Yuropa Lig",
    "Conference League": "Konfırans Lig", "LaLiga": "La Liga", "Manchester United": "Mançestır Yunayted",
    "Manchester City": "Mançestır Siti", "Liverpool": "Livırpul", "Chelsea": "Çelsi", "Tottenham": "Totınım",
    "Newcastle": "Nyukasıl", "Juventus": "Yuventus", "Bayern": "Bayern", "PSG": "pe se ge",
    "VAR": "var", "UEFA": "uefa", "FIFA": "fifa", "NBA": "en bi ey", "NFL": "en ef el", "UFC": "yu ef si",
    "F1": "formula bir", "G20": "ge yirmi", "G7": "ge yedi",
    # kurumlar (İngilizce okunanlar)
    "FBI": "ef bi ay", "CIA": "si ay ey", "BBC": "bi bi si", "CNN": "si en en", "NASA": "nasa", "NATO": "nato",
    "AI": "yapay zekâ", "CEO": "si i o", "GPS": "ci pi es", "USB": "yu es bi", "DNA": "de en a", "PC": "pi si",
    "TV": "televizyon", "TL": "lira", "VS": "karşı", "vs.": "karşı",
    # ülke ve birlikler (ekler ünlü uyumuyla düzeltilir: ABD'nin → Amerika'nın)
    "ABD": "Amerika", "A.B.D.": "Amerika", "BM": "Birleşmiş Milletler",
"SSCB": "Sovyetler Birliği", "BAE": "Birleşik Arap Emirlikleri", "KKTC": "Kıbrıs",
    # kelime gibi okunan Türkçe kısaltmalar
    "MİT": "mit", "YÖK": "yök", "TÜİK": "tüik", "TOKİ": "toki", "ODTÜ": "odtü", "TÜBİTAK": "tübitak",
    "ASELSAN": "aselsan", "HAVELSAN": "havelsan", "ROKETSAN": "roketsan", "BOTAŞ": "botaş", "TEKNOFEST": "teknofest",
    "TÜSİAD": "tüsiad", "MÜSİAD": "müsiad", "SİHA": "siha", "İHA": "iha", "TUSAŞ": "tusaş",
}

# Türkçe harf adları (TBMM → te be me me)
LETTER = {
    "A": "a", "B": "be", "C": "ce", "Ç": "çe", "D": "de", "E": "e", "F": "fe", "G": "ge", "Ğ": "yumuşak ge",
    "H": "he", "I": "ı", "İ": "i", "J": "je", "K": "ke", "L": "le", "M": "me", "N": "ne", "O": "o", "Ö": "ö",
    "P": "pe", "Q": "kü", "R": "re", "S": "se", "Ş": "şe", "T": "te", "U": "u", "Ü": "ü", "V": "ve",
    "W": "dabılyu", "X": "iks", "Y": "ye", "Z": "ze",
}
VOWELS = set("AEIİOÖUÜ")
UPPER = "A-ZÇĞİÖŞÜ"
# Kesme işaretli Türkçe ek: TBMM'de, IMDb'nin, Netflix'te
SUFFIX = r"(?:['’]([a-zçğıöşü]+))?"


_FRONT, _BACK = "eiöü", "aıou"


def _harmonize(spoken: str, suffix: str) -> str:
    """Ek, okunan kelimenin son ünlüsüne uysun: ABD'de (a-be-de) → Amerika + da, ABD'nin → Amerika + nın. "-ki" değişmez."""
    vowels = [ch for ch in spoken.lower() if ch in _FRONT + _BACK]
    if not vowels:
        return suffix
    back = vowels[-1] in _BACK
    keep_ki = suffix.endswith("ki")
    body = suffix[:-2] if keep_ki else suffix
    table = str.maketrans(_FRONT, _BACK) if back else str.maketrans(_BACK, _FRONT)
    return body.translate(table) + ("ki" if keep_ki else "")


def _join(spoken: str, suffix: str | None) -> str:
    return spoken + (_harmonize(spoken, suffix) if suffix else "")


def apply_lexicon(text: str, lex: dict | None = None) -> str:
    """Uzun ifadeden kısaya; büyük/küçük harf duyarlı, kelime sınırında. Kesme işaretli ek okunuşa yapışır."""
    merged = {**BASE_LEXICON, **(lex or {})}
    for src in sorted(merged, key=len, reverse=True):
        dst = str(merged[src]).strip()
        if not src or not dst:
            continue
        pat = rf"(?<![\w]){re.escape(src)}(?![\w+]){SUFFIX}"
        text = re.sub(pat, lambda m, d=dst: _join(d, m.group(1)), text)
    return text


def _is_word_like(w: str) -> bool:
    """NATO, UEFA, ASELSAN gibi kelime olarak okunanlar: en az 4 harf, yeterince ünlü, iki ünsüzle bitmiyor."""
    if len(w) < 4:
        return False
    v = sum(ch in VOWELS for ch in w)
    if v / len(w) < 0.34:
        return False
    return not (w[-1] not in VOWELS and w[-2] not in VOWELS)


def spell_acronyms(text: str) -> str:
    """Sözlükte olmayan 2-6 harflik BÜYÜK HARF kısaltmaları harf harf okur (Romen rakamları normalize_tr'de çözülmüş olur)."""
    def rep(m):
        w, suffix = m.group(1), m.group(2)
        if _is_word_like(w):
            return _join(w.replace("I", "ı").replace("İ", "i").lower(), suffix)
        return _join(" ".join(LETTER.get(ch, ch) for ch in w), suffix)
    return re.sub(rf"(?<![\w])([{UPPER}]{{2,6}})(?![\w]){SUFFIX}", rep, text)


if __name__ == "__main__":
    for s in ["TBMM'de bütçe görüşüldü.", "IMDb'nin listesinde Netflix'in dizisi var.", "AİHM ve ABD açıklama yaptı.",
              "NATO ve UEFA toplantısı", "G20 zirvesi", "THY'nin uçağı", "VAR incelemesi", "ASELSAN'ın yeni sistemi"]:
        print(spell_acronyms(apply_lexicon(s)))


# ───────────── Dini kısaltmalar ve şapkalı harfler (v2) ─────────────
# Altyazıda "(s.a.v.)" kalır; seslendirmede açık okunur.
_RELIGIOUS = [
    (r"ﷺ", "sallallahu aleyhi vesellem"),
    (r"\(\s*a\.?\s*s\.?\s*m\.?\s*\)", "aleyhissalatu vesselam"),
    (r"\(\s*s\.?\s*a\.?\s*[vs]\.?\s*\)", "sallallahu aleyhi vesellem"),
    (r"(?<![\w.])s\.\s*a\.\s*[vs]\.?(?![\w])", "sallallahu aleyhi vesellem"),
    (r"\(\s*a\.?\s*s\.?\s*\)", "aleyhisselam"),
    (r"(?<![\w.])a\.\s*s\.(?![\w])", "aleyhisselam"),
    (r"\(\s*r\.?\s*a\.?\s*\)", "radıyallahu anh"),
    (r"\(\s*c\.?\s*c\.?\s*\)", "celle celalühü"),
    (r"\(\s*k\.?\s*s\.?\s*\)", "kuddise sırruh"),
    # Milattan önce / sonra: M.Ö., M.S., MÖ, MS (noktasız olanlar yalnızca sayının yanındayken)
    (r"(?<![\w])M\.\s*Ö\.?", "milattan önce"),
    (r"(?<![\w])M\.\s*S\.?(?![\w])", "milattan sonra"),
    (r"(?<![\w])MÖ(?=\s*\d)|(?<=\d)\s*MÖ(?![\w])", " milattan önce"),
    (r"(?<![\w])MS(?=\s*\d)|(?<=\d)\s*MS(?![\w])", " milattan sonra"),
    (r"(?<![\w])Hz\.\s*", "Hazreti "),
    (r"(?<![\w])hz\.\s*", "hazreti "),
]


def expand_religious(text: str) -> str:
    """(s.a.v.) → sallallahu aleyhi vesellem, (a.s.) → aleyhisselam, Hz. → Hazreti …"""
    for pat, rep in _RELIGIOUS:
        flags = 0 if ("Hz" in pat or "hz" in pat or "MÖ" in pat or "MS" in pat) else re.IGNORECASE
        text = re.sub(pat, rep, text, flags=flags)
    return re.sub(r"  +", " ", text).strip()


# Arapça/Farsça kökenli kelimelerde UZUN ünlü: model şapkayı tanımıyor, ğ ise önceki ünlüyü uzatıyor
# (câsus → cağsus, sadâkat → sadağkat). Ölçüldü: Whisper kelimeyi yine doğru duyuyor, ünlü belirgin uzuyor.
# Kök + Türkçe ekler eşleşir (casusluk, sadakatini). Kısa ve başka kelimenin başı olabilecek kökler (vali→valiz,
# kadı→kadın) bilerek yok. Panelden eklenen okunuş sözlüğü bunun üstüne yazılabilir.
LONG_VOWEL_STEMS = {
    "casus": "cağsus", "sadakat": "sadağkat", "adalet": "adağlet", "ibadet": "ibağdet", "kıyamet": "kıyağmet",
    "ahiret": "ağhiret", "zalim": "zağlim", "selam": "selağm", "islam": "islağm", "imam": "imağm", "iman": "imağn",
    "kuran": "kurağn", "ayet": "ağyet", "şahit": "şağhit", "şahid": "şağhid", "kanun": "kağnun", "katip": "kağtip",
    "hatıra": "hağtıra", "mübarek": "mübağrek", "itilaf": "itilağf", "cami": "cağmi", "sahabe": "sahağbe",
    "cihat": "cihağt", "cihad": "cihağd", "alim": "ağlim", "alem": "ağlem", "amin": "ağmin", "tarih": "tağrih",
    "inayet": "inağyet", "kerametl": "kerağmetl", "keramet": "kerağmet", "rivayet": "rivağyet", "nasihat": "nasiyhat",
    "şefaat": "şefağat", "kainat": "kağinat", "hidayet": "hidağyet", "ziyaret": "ziyağret", "hilafet": "hilağfet",
    "saadet": "saağdet", "kanaat": "kanağat", "cemaat": "cemağat", "ticaret": "ticağret", "esaret": "esağret",
}
_TR = "a-zçğıöşüâîû"


def long_vowels(text: str) -> str:
    def rep(m: re.Match) -> str:
        w = m.group(0)
        stem, rest = m.group(1), m.group(2)
        if rest.startswith("oğl"):   # soyadı: İmamoğlu, Selamoğlu
            return w
        key = ("i" if stem[0] == "İ" else "ı" if stem[0] == "I" else stem[0].lower()) + stem[1:]
        dst = LONG_VOWEL_STEMS[key]
        if w[0].isupper():
            dst = ("İ" if dst[0] == "i" else dst[0].upper()) + dst[1:]
        return dst + rest
    # Büyük/küçük harf duyarsız eşleşme yerine iki biçim açıkça yazılır: (?i) ı ile i'yi eşit sayıp alım → alim yapıyordu
    forms = []
    for st in LONG_VOWEL_STEMS:
        forms += [st, ("İ" if st[0] == "i" else "I" if st[0] == "ı" else st[0].upper()) + st[1:]]
    stems = "|".join(sorted(map(re.escape, forms), key=len, reverse=True))
    pat = rf"(?<![{_TR}A-ZÇĞİÖŞÜ])({stems})([{_TR}]*)(?![{_TR}])"
    return re.sub(pat, rep, text)


# Şapka: k/g/l'den sonra inceltme (Kâbe, hikâye, lâle) → düz a; başka yerde uzunluk (Kur'ân, câmi) → ağ
def plain_marks(text: str) -> str:
    """Uzun ünlüleri ğ ile yazar, şapkaları kaldırır ve kelime içi kesmeyi siler (Kur'ân → Kurağn, i'tilâf → itilağf).
    Model şapkalı harfi ve kelime ortasındaki kesmeyi tanımıyor. En sonda uygulanır."""
    text = re.sub(r"(?<=\w)['’](?=\w)", "", text)
    text = long_vowels(text)
    text = re.sub(r"(?<=[kglKGL])â", "a", text)
    text = re.sub(r"(?<=[kglKGL])Â", "A", text)
    text = re.sub(r"â(?=[bcçdfghjklmnprsştvyz])", "ağ", text)
    text = re.sub(r"Â(?=[bcçdfghjklmnprsştvyz])", "Ağ", text)
    return text.translate(str.maketrans({"â": "a", "î": "i", "û": "u", "Â": "A", "Î": "İ", "Û": "U"}))


def prepare_for_tts(text: str, lex: dict | None, normalize, spell) -> str:
    """Seslendirme metninin tek giriş noktası (tts ve ses temizleme aynı metni kullanır)."""
    return plain_marks(spell(normalize(apply_lexicon(expand_religious(text), lex))))
