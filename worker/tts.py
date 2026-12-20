"""
Kendi sesinden Türkçe seslendirme — Chatterbox Multilingual (Resemble AI, MIT lisans).
GitHub Actions'ta CPU üzerinde çalışır. Node worker (render.mjs) çağırır.

Kullanım:
  python worker/tts.py --ref ref.wav --jobs jobs.json --out outdir
jobs.json: [{"id": "sec_-1", "text": "..."}, ...]  → outdir/<id>.wav
"""
import os as _os
# Chatterbox/HF ilerleme çubukları saniyede yüzlerce satır basıyordu; worker penceresindeki PowerShell bunu
# işlerken işlemciyi %90+ yiyordu (bilgisayarın ısınıp kapanmasının bir sebebi). Hepsini kapat.
_os.environ.setdefault("TQDM_DISABLE", "1")
_os.environ.setdefault("HF_HUB_DISABLE_PROGRESS_BARS", "1")
_os.environ.setdefault("TRANSFORMERS_VERBOSITY", "error")
# Matematik kütüphaneleri import anında iş parçacığı havuzu kurar: sınırı import'lardan ÖNCE ver
_t = _os.environ.get("TTS_THREADS") or str(max(2, (_os.cpu_count() or 4) // 4))
for _k in ("OMP_NUM_THREADS", "MKL_NUM_THREADS", "OPENBLAS_NUM_THREADS", "NUMEXPR_NUM_THREADS", "NUMBA_NUM_THREADS"):
    _os.environ.setdefault(_k, _t)
import argparse
import json
import os
import re
import sys
import time


def _ensure_pkg_resources() -> None:
    """resemble-perth (Chatterbox filigranı) `from pkg_resources import resource_filename` yapar.
    uv ile kurulan ortamda setuptools yoksa bu import düşer, perth.PerthImplicitWatermarker None
    olur ve model 'NoneType object is not callable' ile açılmaz. Gerekirse küçük bir yedek modül koy."""
    try:
        import pkg_resources  # noqa: F401
        return
    except ImportError:
        pass
    import importlib
    import types

    def resource_filename(package: str, resource: str) -> str:
        mod = sys.modules.get(package) or importlib.import_module(package)
        return os.path.join(os.path.dirname(mod.__file__), *resource.split("/"))

    shim = types.ModuleType("pkg_resources")
    shim.resource_filename = resource_filename
    sys.modules["pkg_resources"] = shim


_ensure_pkg_resources()

# numba (librosa üzerinden) derlenmiş fonksiyonları önbelleğe yazar. Varsayılan yer site-packages
# içindeki __pycache__; bilgisayar aniden kapanınca bu dosyalar sıfır baytla yarım kalıp
# "UnpicklingError: invalid load key '\x00'" verir. Önbelleği kendi klasörümüzde tut ki bozulursa silebilelim.
NUMBA_CACHE = os.environ.get("NUMBA_CACHE_DIR") or os.path.join(
    os.path.dirname(os.path.abspath(__file__)), ".numba-cache")
os.environ["NUMBA_CACHE_DIR"] = NUMBA_CACHE

from tr_numbers import normalize_tr  # noqa: E402
from tr_lexicon import apply_lexicon, prepare_for_tts, spell_acronyms  # noqa: E402,F401
import torch  # noqa: E402

# Dizüstünde ses üretimi tüm çekirdekleri saatlerce %100 kullanınca makine ısınıp aniden kapanıyordu
# (Kernel-Power 41). İş parçacığı sayısını sınırla ve süreci düşük önceliğe al: biraz yavaş ama güvenli.
_threads = int(os.environ.get("TTS_THREADS") or max(2, (os.cpu_count() or 4) // 4))
torch.set_num_threads(_threads)
torch.set_num_interop_threads(1)
if os.name == "nt":
    try:
        import ctypes
        BELOW_NORMAL = 0x00004000
        ctypes.windll.kernel32.SetPriorityClass(ctypes.windll.kernel32.GetCurrentProcess(), BELOW_NORMAL)
    except Exception:  # noqa: BLE001 — öncelik ayarlanamazsa yine de çalış
        pass
COOLDOWN_SEC = float(os.environ.get("TTS_COOLDOWN_SEC", "1.5"))  # parçalar arası soğuma molası
import soundfile as sf  # noqa: E402

MAX_CHARS = 260  # tek üretim ~40 sn ile sınırlı; cümle grupları bu boyda tutulur


def split_text(text: str) -> list[str]:
    text = re.sub(r"\s+", " ", text).strip()
    # cümlelere böl
    sentences = re.split(r"(?<=[.!?…])\s+", text)
    chunks, cur = [], ""
    for s in sentences:
        if not s:
            continue
        # çok uzun cümleyi virgül/noktalı virgülden böl
        parts = [s] if len(s) <= MAX_CHARS else re.split(r"(?<=[,;:])\s+", s)
        for p in parts:
            while len(p) > MAX_CHARS:  # yine de uzunsa kelime sınırından kes
                cut = p.rfind(" ", 0, MAX_CHARS)
                cut = cut if cut > 50 else MAX_CHARS
                chunks.append(p[:cut].strip())
                p = p[cut:].strip()
            if len(cur) + len(p) + 1 <= MAX_CHARS:
                cur = f"{cur} {p}".strip()
            else:
                if cur:
                    chunks.append(cur)
                cur = p
    if cur:
        chunks.append(cur)
    return [c for c in chunks if re.search(r"\w", c)]


def trim_artifacts(wav: "torch.Tensor", sr: int) -> "torch.Tensor":
    """Chatterbox bazen konuşma bittikten sonra kısa bir hışırtı/nefes kuyruğu üretir (ve nadiren başta).
    Enerjiye göre konuşmanın başı ve sonu bulunur; ötesi kesilir, tıklama olmasın diye yumuşak geçiş yapılır."""
    x = wav.squeeze(0)
    n = x.shape[0]
    frame, hop = int(sr * 0.02), int(sr * 0.01)
    if n < frame * 4:
        return wav
    frames = x.unfold(0, frame, hop)
    rms = frames.pow(2).mean(dim=1).sqrt()
    speech = torch.quantile(rms, 0.9).item()
    if speech <= 1e-5:
        return wav
    active = (rms > speech * 0.12).nonzero().flatten()   # konuşmanın ~18 dB altı = hışırtı/gürültü
    if active.numel() == 0:
        return wav
    start = max(0, int(active[0]) * hop - int(sr * 0.04))
    end = min(n, int(active[-1]) * hop + frame + int(sr * 0.12))
    y = x[start:end].clone()
    fin, fout = min(int(sr * 0.01), y.shape[0] // 4), min(int(sr * 0.06), y.shape[0] // 4)
    if fin > 0:
        y[:fin] *= torch.linspace(0, 1, fin)
    if fout > 0:
        y[-fout:] *= torch.linspace(1, 0, fout)
    return y.unsqueeze(0)


def compress_gaps(wav: "torch.Tensor", sr: int, max_gap: float = 0.6, keep: float = 0.3) -> "torch.Tensor":
    """Model bazen cümle içinde 5-10 sn'lik hışırtılı duraklama üretir. Konuşmanın ~18 dB altında kalan
    max_gap'ten uzun bölümler `keep` saniyeye indirilir (ortası atılır, kenarlarda yumuşak geçiş)."""
    x = wav.squeeze(0)
    n = x.shape[0]
    frame, hop = int(sr * 0.02), int(sr * 0.01)
    if n < frame * 4:
        return wav
    rms = x.unfold(0, frame, hop).pow(2).mean(dim=1).sqrt()
    speech = torch.quantile(rms, 0.9).item()
    if speech <= 1e-5:
        return wav
    quiet = (rms < speech * 0.12).tolist()
    out, pos, i = [], 0, 0
    min_frames = int(max_gap / 0.01)
    while i < len(quiet):
        if not quiet[i]:
            i += 1
            continue
        j = i
        while j < len(quiet) and quiet[j]:
            j += 1
        if j - i >= min_frames:
            a, b = i * hop, min(n, j * hop)
            half = int(sr * keep / 2)
            out.append(x[pos:a + half])
            tail = x[b - half:b].clone()
            fade = min(int(sr * 0.02), tail.shape[0])
            if fade > 0:
                tail[:fade] *= torch.linspace(0, 1, fade)
            out.append(tail)
            pos = b
        i = j
    if not out:
        return wav
    out.append(x[pos:])
    return torch.cat(out).unsqueeze(0)


# ───────────── Whisper denetimi ─────────────
# Chatterbox bazen metin bittikten sonra ya da duraklamada konuşma yüksekliğinde anlamsız mırıltı üretir;
# enerjiye bakan filtreler bunu yakalayamaz. Her parça Whisper ile dinlenir: metnin son kelimesinden
# sonrası kesilir, kelimeler arası uzun boşluklar kısaltılır, metne hiç benzemeyen parça yeniden üretilir.
_ASR = None
_LAST_GOT: list[str] = []   # asr_clean'in son duyduğu kelimeler (kelime düzeyinde okunuş denetimi için)


def _asr():
    global _ASR
    if _ASR is None and os.environ.get("TTS_ASR", "1") != "0":
        try:
            from faster_whisper import WhisperModel
            _ASR = WhisperModel(os.environ.get("TTS_ASR_MODEL", "small"), device="cpu", compute_type="int8",
                                cpu_threads=max(1, os.cpu_count() or 2))
            print("[tts] whisper denetimi açık", flush=True)
        except Exception as e:  # kurulamazsa eski enerji filtresiyle devam
            print(f"[tts] whisper yüklenemedi, denetimsiz devam: {e}", file=sys.stderr, flush=True)
            _ASR = False
    return _ASR or None


def _norm_words(t: str) -> list[str]:
    t = t.replace("I", "ı").replace("İ", "i").lower()
    return re.findall(r"[a-zçğıöşüâîû0-9]+", t)


def asr_clean(wav: "torch.Tensor", sr: int, text: str):
    """(temiz_ses, benzerlik 0..1) döner. Whisper yoksa (ses, 1.0)."""
    global _LAST_GOT
    _LAST_GOT = []
    asr = _asr()
    if asr is None:
        return wav, 1.0
    import difflib
    import numpy as np
    x = wav.squeeze(0)
    # Whisper 16 kHz bekler
    x16 = torch.nn.functional.interpolate(x.view(1, 1, -1), scale_factor=16000 / sr, mode="linear", align_corners=False).view(-1)
    segs, _ = asr.transcribe(x16.numpy().astype(np.float32), language="tr", word_timestamps=True,
                             beam_size=1, vad_filter=False, condition_on_previous_text=False)
    words = [w for sg in segs for w in (sg.words or [])]
    if not words:
        return wav, 0.0
    exp = _norm_words(text)
    # Whisper sayıları rakamla yazar ("iki bin yirmi altı" → "2026"); metinle kıyaslamadan önce
    # aynı okunuşa çevir, yoksa doğru okunan yıl/sayı "mırıltı" sanılıp kesiliyordu
    got = ["".join(_norm_words(normalize_tr(w.word))) for w in words]
    # Beklenen son kelimeye en iyi uyan transkript kelimesi (son 6 içinde) → orada bitir
    last = exp[-1] if exp else ""
    end_i = len(words) - 1
    if last:
        best, best_r = None, 0.0
        for i in range(len(words) - 1, max(-1, len(words) - 7), -1):
            r = difflib.SequenceMatcher(None, last, got[i]).ratio()
            if r > best_r + 1e-6:
                best, best_r = i, r
        if best is not None and best_r >= 0.6:
            end_i = best
    # benzerlik yalnızca kesilen kısma göre (sondaki mırıltı zaten atılıyor, cezalandırma)
    # harf düzeyinde: Whisper'ın yazım hatalarına (ek, ünlü) toleranslı
    sim = difflib.SequenceMatcher(None, "".join(exp), "".join(got[:end_i + 1])).ratio()
    _LAST_GOT = [g for g in got[:end_i + 1] if g]
    start = max(0.0, words[0].start - 0.08)
    end = min(len(x) / sr, words[end_i].end + 0.18)
    # Araya giren mırıltı: harf düzeyinde hizalamada metinle neredeyse hiç örtüşmeyen kelimeler.
    # Whisper gerçek kelimeyi de yanlış yazabildiği için yalnızca ≥3 kelimelik ya da ≥1 sn'lik
    # kesintisiz "örtüşmeyen" dizi atılır (tek tük yanlış duyulan kelime kalır).
    exp_s = "".join(exp)
    got_s, owner = "", []
    for i in range(end_i + 1):
        got_s += got[i]
        owner += [i] * len(got[i])
    hit = [0] * (end_i + 1)
    for blk in difflib.SequenceMatcher(None, exp_s, got_s, autojunk=False).get_matching_blocks():
        if blk.size >= 3:   # 1-2 harflik tesadüfi eşleşmeler sayılmaz
            for k in range(blk.b, blk.b + blk.size):
                hit[owner[k]] += 1
    exp_set = set(exp)

    def looks_real(wd: str) -> bool:   # metindeki herhangi bir kelimeye benziyor mu (yanlış duyulmuş gerçek kelime)
        return any(difflib.SequenceMatcher(None, wd, e).ratio() >= 0.5 for e in exp_set)

    bad = [i for i in range(end_i + 1) if got[i] and hit[i] / len(got[i]) < 0.34 and not looks_real(got[i])]
    drop, run = set(), []
    for i in bad + [None]:
        if run and (i is None or i != run[-1] + 1):
            if len(run) >= 3 or words[run[-1]].end - words[run[0]].start >= 1.0:
                drop.update(run)
            run = []
        if i is not None:
            run.append(i)
    # Kelimeler arası 0,8 sn'den uzun boşluk → 0,3 sn (boşluktaki mırıltı/hışırtı gider)
    spans, cur_s = [], start
    prev_end = start
    for i in range(end_i + 1):
        w = words[i]
        if i in drop:
            continue
        if w.start - prev_end > 0.8:
            spans.append((cur_s, prev_end + 0.15))
            cur_s = w.start - 0.15
        prev_end = max(prev_end, w.end)
    spans.append((cur_s, end))
    parts = []
    for a, b in spans:
        seg = x[int(a * sr):int(b * sr)].clone()
        f = min(int(sr * 0.02), seg.shape[0] // 4)
        if f > 0:
            seg[:f] *= torch.linspace(0, 1, f)
            seg[-f:] *= torch.linspace(1, 0, f)
        parts.append(seg)
    y = torch.cat(parts) if parts else x
    return y.unsqueeze(0), sim


def word_errors(text: str, got: list[str]) -> list[str]:
    """Metindeki kelimelerden Whisper'ın duymadığı/yanlış duyduklarını döner (casus → "jasuf", kimse → "kinçe").
    Kelimeler sırayla hizalanır; 4 harften kısa kelimeler ve ekin farklı duyulması (kök aynıysa) tolere edilir."""
    import difflib
    exp = [w for w in _norm_words(text) if len(w) >= 4]
    if not got or not exp:
        return []
    bad, j = [], 0
    for w in exp:
        best, best_k = 0.0, None
        for k in range(j, min(len(got), j + 4)):          # sıradaki birkaç kelimeye bak
            r = difflib.SequenceMatcher(None, w, got[k]).ratio()
            # kök aynı, ek farklı duyulduysa (sadakatini ~ sadakatin) doğru say
            stem = max(5, len(w) - 3)
            if len(w) >= 6 and len(got[k]) >= stem and got[k][:stem] == w[:stem]:
                r = max(r, 0.9)
            if r > best:
                best, best_k = r, k
        if best >= 0.8 and best_k is not None:
            j = best_k + 1
        else:
            bad.append(w)
    return bad


MAX_TRIES = int(os.environ.get("TTS_MAX_TRIES", "4"))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--ref", required=True)
    ap.add_argument("--jobs", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--lang", default="tr")
    args = ap.parse_args()

    torch.set_num_threads(max(1, os.cpu_count() or 2))
    from chatterbox.mtl_tts import ChatterboxMultilingualTTS

    t0 = time.time()
    # Kaggle/GPU'da CUDA, dizüstünde CPU
    device = "cuda" if torch.cuda.is_available() else "cpu"
    model = ChatterboxMultilingualTTS.from_pretrained(device=device)
    model.prepare_conditionals(args.ref, exaggeration=0.6)
    print(f"[tts] model hazır ({time.time() - t0:.0f} sn)", flush=True)

    jobs = json.load(open(args.jobs, encoding="utf-8"))
    os.makedirs(args.out, exist_ok=True)
    pause = torch.zeros(1, int(model.sr * 0.28))  # cümle arası kısa nefes

    for job in jobs:
        # rakamları okunuşa çevir (model "2026", "%15", "9." okuyamıyor)
        # önce yabancı isim/kısaltma okunuşları (IMDb → ay em di bi), sonra sayılar, en son kalan kısaltmalar harf harf
        chunks = split_text(prepare_for_tts(job["text"], job.get("lex"), normalize_tr, spell_acronyms))
        if not chunks:
            continue
        t1 = time.time()
        pieces = []
        for i, chunk in enumerate(chunks):
            # Her parça Whisper ile dinlenir. Metne benzemeyen (mırıltı/eksik) ya da tek bir kelimesi yanlış okunan
            # (casus → "cağsus/jasuf") parça farklı örneklemeyle yeniden üretilir; en az hatalı deneme seçilir.
            best, best_key = None, None
            temps = [0.65, 0.5, 0.8, 0.4]
            for attempt in range(MAX_TRIES):
                torch.manual_seed(1000 * i + attempt)
                wav = model.generate(
                    chunk,
                    language_id=args.lang,
                    exaggeration=0.6,   # daha vurgulu, kendinden emin anlatım
                    cfg_weight=0.45,    # oturaklı tempo
                    temperature=temps[attempt % len(temps)],
                )
                clean, sim = asr_clean(trim_artifacts(wav.cpu(), model.sr), model.sr, chunk)
                errs = word_errors(chunk, _LAST_GOT) if _ASR else []
                key = (sim < 0.6, len(errs), -sim)          # önce mırıltısız, sonra en az yanlış kelime
                if best_key is None or key < best_key:
                    best, best_key = clean, key
                if sim >= 0.6 and not errs:
                    break
                why = f"yanlış okunan: {', '.join(errs[:4])}" if errs else f"metne benzerlik {sim:.2f}"
                print(f"[tts] parça {i + 1}: {why} — yeniden üretiliyor ({attempt + 1}/{MAX_TRIES})", flush=True)
            pieces.append(compress_gaps(best, model.sr))
            pieces.append(pause)
            if COOLDOWN_SEC > 0:
                time.sleep(COOLDOWN_SEC)
        audio = torch.cat(pieces, dim=1)
        path = os.path.join(args.out, f"{job['id']}.wav")
        # soundfile: Windows ve Linux'ta ek ses arka ucu gerektirmeden WAV yazar
        sf.write(path, audio.squeeze(0).numpy(), model.sr, subtype="PCM_16")
        dur = audio.shape[1] / model.sr
        print(f"[tts] {job['id']}: {len(chunks)} parça, {dur:.1f} sn ses, {time.time() - t1:.0f} sn sürdü", flush=True)

    print(f"[tts] bitti ({time.time() - t0:.0f} sn)", flush=True)


def _is_corrupt_cache_error(e: BaseException) -> bool:
    import pickle
    import traceback
    tb = "".join(traceback.format_exception(type(e), e, e.__traceback__))
    return isinstance(e, (pickle.UnpicklingError, EOFError)) and "numba" in tb


def clean_existing(jobs_path: str, out_dir: str):
    """Hazır ses dosyalarını yeniden seslendirmeden temizler (eski kayıtlar için render öncesi)."""
    import soundfile as sf_
    jobs = json.load(open(jobs_path, encoding="utf-8"))
    os.makedirs(out_dir, exist_ok=True)
    for job in jobs:
        x, sr = sf_.read(job["audio"], dtype="float32", always_2d=False)
        if x.ndim > 1:
            x = x.mean(axis=1)
        text = prepare_for_tts(job["text"], job.get("lex"), normalize_tr, spell_acronyms)
        y, sim = asr_clean(torch.from_numpy(x).unsqueeze(0), sr, text)
        y = compress_gaps(y, sr)
        sf_.write(os.path.join(out_dir, f"{job['id']}.wav"), y.squeeze(0).numpy(), sr, subtype="PCM_16")
        print(f"[clean] {job['id']}: {len(x) / sr:.1f} → {y.shape[1] / sr:.1f} sn (benzerlik {sim:.2f})", flush=True)


if __name__ == "__main__" and "--clean" in sys.argv:
    ap = argparse.ArgumentParser()
    ap.add_argument("--clean", action="store_true")
    ap.add_argument("--jobs", required=True)
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    clean_existing(a.jobs, a.out)
    sys.exit(0)

if __name__ == "__main__":
    try:
        main()
    except Exception as e:  # Node tarafı stderr'den okur
        if _is_corrupt_cache_error(e) and not os.environ.get("TTS_CACHE_RETRIED"):
            # bozuk numba önbelleği: sil ve süreci bir kez temiz başlat
            import shutil
            print(f"[tts] bozuk numba önbelleği temizleniyor: {NUMBA_CACHE}", file=sys.stderr, flush=True)
            shutil.rmtree(NUMBA_CACHE, ignore_errors=True)
            os.environ["TTS_CACHE_RETRIED"] = "1"
            import subprocess
            sys.exit(subprocess.call([sys.executable, *sys.argv]))
        print(f"[tts] HATA: {e}", file=sys.stderr, flush=True)
        raise
