"""
Ambiyans ses motoru: katmanlardan dikişsiz döngülenebilir bir "ses yatağı" (WAV) üretir.

Kullanım:
  python soundscape.py --spec spec.json --out bed.wav --seconds 900

spec.json:
  {"seed": 7, "layers": [
     {"type": "rain", "level": 0.8, "intensity": "medium"},
     {"type": "thunder", "level": 0.5, "every": 120},
     {"type": "fire", "level": 0.6},
     {"type": "file", "path": "birds.mp3", "level": 0.7},     # Freesound (CC0) kaydı, döngüyle uzatılır
     {"type": "pad", "level": 0.35, "key": "D", "mood": "calm"}
  ]}

Kodla üretilen katmanlar (rain, rain_window, thunder, fire, wind, ocean, stream, brown/pink/white noise, pad)
her çalışmada seed'e göre farklıdır: hazır bir kaydın kopyası değil, özgün sentezdir.
Çıktı 44.1 kHz stereo; sonu başına yumuşakça bağlanır (saatlerce döngüde dikiş duyulmaz).
"""
import argparse
import inspect
import json
import math
import subprocess

import numpy as np
import soundfile as sf

SR = 44100
BLOCK = 20 * SR          # FFT ile renklendirme 20 sn'lik bloklarla (bellek)
FADE = SR                # bloklar arası 1 sn çapraz geçiş


def _shaped_noise(n: int, rng, color: float = 1.0, lo: float = 20, hi: float = 16000) -> np.ndarray:
    """1/f^color renkli, [lo, hi] bandına sınırlı gürültü (stereo, bloklar halinde)."""
    out = np.zeros((n, 2), dtype=np.float32)
    pos = 0
    win_in = np.linspace(0, 1, FADE, dtype=np.float32)
    while pos < n:
        m = min(BLOCK + FADE, n - pos + FADE)
        spec = np.fft.rfft(rng.standard_normal((2, m)), axis=1)
        f = np.fft.rfftfreq(m, 1 / SR)
        shape = np.where((f >= lo) & (f <= hi), 1.0 / np.maximum(f, 1.0) ** (color / 2), 0.0)
        # bant kenarlarını yumuşat
        shape *= np.clip((f - lo) / (lo * 0.5 + 1), 0, 1) * np.clip((hi * 1.2 - f) / (hi * 0.2 + 1), 0, 1)
        x = np.fft.irfft(spec * shape, n=m, axis=1).T.astype(np.float32)
        x /= (np.std(x) + 1e-9)
        take = min(m, n - pos)
        if pos == 0:
            out[:take] = x[:take]
        else:
            k = min(FADE, take)
            out[pos - FADE:pos - FADE + k] = out[pos - FADE:pos - FADE + k] * (1 - win_in[:k, None]) + x[:k] * win_in[:k, None]
            rest = min(take - FADE, n - pos)
            if rest > 0:
                out[pos:pos + rest] = x[FADE:FADE + rest]
        pos += BLOCK
    return out


def _env(n: int, rng, period: float, depth: float) -> np.ndarray:
    """Yavaş, rastgele genlik zarfı (0..1 arası değil; 1-depth..1)."""
    k = max(4, int(n / (period * SR)) + 4)
    pts = rng.random(k)
    t = np.linspace(0, k - 1, n)
    e = np.interp(t, np.arange(k), pts)
    return (1 - depth + depth * e).astype(np.float32)


def _impulses(n: int, rng, rate: float, kernel_ms: tuple, lo_amp: float, hi_amp: float, bright: float) -> np.ndarray:
    """Damla/çıtırtı: rastgele zamanlı kısa sönümlü gürültü patlamaları."""
    out = np.zeros((n, 2), dtype=np.float32)
    count = int(n / SR * rate)
    if count <= 0:
        return out
    times = rng.integers(0, n, count)
    for t in times:
        L = int(SR * rng.uniform(*kernel_ms) / 1000)
        if t + L >= n or L < 8:
            continue
        burst = rng.standard_normal(L).astype(np.float32)
        if bright < 1:
            burst = np.convolve(burst, np.ones(max(1, int(1 / bright)), dtype=np.float32) / max(1, int(1 / bright)), "same")
        burst *= np.exp(-np.linspace(0, 6, L)).astype(np.float32)
        a = rng.uniform(lo_amp, hi_amp)
        pan = rng.uniform(0.2, 0.8)
        out[t:t + L, 0] += burst * a * (1 - pan) * 2
        out[t:t + L, 1] += burst * a * pan * 2
    return out


def rain(n, rng, intensity="medium", window=False):
    lvl = {"light": 0.55, "medium": 1.0, "heavy": 1.6}.get(intensity, 1.0)
    bed = _shaped_noise(n, rng, color=0.6, lo=300, hi=12000 if not window else 5000)
    bed *= _env(n, rng, 25, 0.25)[:, None]
    drops = _impulses(n, rng, rate=40 * lvl, kernel_ms=(2, 9), lo_amp=0.4, hi_amp=1.6, bright=1.0 if not window else 0.34)
    x = bed * 0.55 * lvl + drops * 0.5
    if window:   # cama vuran damla + yakın tıkırtı
        x += _impulses(n, rng, rate=2.5, kernel_ms=(15, 40), lo_amp=0.8, hi_amp=1.8, bright=0.25) * 0.6
    return x


def thunder(n, rng, every=150):
    out = np.zeros((n, 2), dtype=np.float32)
    t = int(rng.uniform(0.2, 0.6) * every * SR)
    while t < n:
        L = int(SR * rng.uniform(6, 14))
        if t + L >= n:
            break
        rum = _shaped_noise(L, rng, color=2.0, lo=20, hi=400)
        env = np.minimum(np.linspace(0, 8, L), 1) * np.exp(-np.linspace(0, rng.uniform(3, 5), L))
        env *= 0.6 + 0.4 * np.abs(np.sin(np.linspace(0, rng.uniform(4, 9), L)))
        out[t:t + L] += rum * env[:, None].astype(np.float32) * rng.uniform(0.6, 1.3)
        t += int(SR * every * rng.uniform(0.6, 1.4))
    return out


def fire(n, rng):
    base = _shaped_noise(n, rng, color=1.6, lo=40, hi=3000) * 0.5 * _env(n, rng, 6, 0.4)[:, None]
    crackle = _impulses(n, rng, rate=18, kernel_ms=(1, 5), lo_amp=0.3, hi_amp=1.2, bright=1.0)
    pops = _impulses(n, rng, rate=0.6, kernel_ms=(8, 25), lo_amp=1.0, hi_amp=2.2, bright=0.5)
    return base + crackle * 0.55 + pops * 0.5


def wind(n, rng):
    x = _shaped_noise(n, rng, color=1.8, lo=60, hi=2500)
    return x * _env(n, rng, 9, 0.8)[:, None] * 0.8


def ocean(n, rng):
    x = _shaped_noise(n, rng, color=1.0, lo=60, hi=9000)
    t = np.arange(n) / SR
    period = rng.uniform(8, 12)
    wave = 0.5 + 0.5 * np.sin(2 * np.pi * t / period + rng.uniform(0, 6)) ** 3
    wave = np.clip(wave, 0, 1) * _env(n, rng, period * 3, 0.4)
    return x * wave[:, None].astype(np.float32)


def stream(n, rng):
    x = _shaped_noise(n, rng, color=0.4, lo=400, hi=9000)
    bub = _impulses(n, rng, rate=25, kernel_ms=(4, 15), lo_amp=0.3, hi_amp=1.0, bright=0.5)
    return x * 0.45 * _env(n, rng, 2, 0.5)[:, None] + bub * 0.4


NOTES = {"C": 0, "C#": 1, "D": 2, "D#": 3, "E": 4, "F": 5, "F#": 6, "G": 7, "G#": 8, "A": 9, "A#": 10, "B": 11}


def pad(n, rng, key="D", mood="calm"):
    """Yumuşak ambient müzik yatağı: yavaş değişen akorlar (insan sesi yok)."""
    root = 48 + NOTES.get(key, 2)            # MIDI
    prog = {"calm": [(0, 4, 7, 11), (5, 9, 12, 16), (9, 12, 16, 19), (7, 11, 14, 17)],
            "dark": [(0, 3, 7, 10), (8, 12, 15, 19), (5, 8, 12, 15), (7, 10, 14, 17)],
            "hopeful": [(0, 4, 7, 14), (7, 11, 14, 18), (9, 12, 16, 21), (5, 9, 12, 16)]}.get(mood, None)
    prog = prog or [(0, 4, 7, 11)]
    chord_len = int(SR * rng.uniform(7, 10))
    out = np.zeros((n, 2), dtype=np.float32)
    t0 = 0
    i = int(rng.integers(0, len(prog)))
    while t0 < n:
        L = min(chord_len + SR * 3, n - t0)
        t = np.arange(L) / SR
        env = np.minimum(t / 3, 1) * np.minimum((L / SR - t) / 3, 1)
        for semis in prog[i % len(prog)]:
            f = 440 * 2 ** ((root + semis - 69) / 12)
            det = rng.uniform(-0.6, 0.6)
            tone = (np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * 2 * f * t) + 0.12 * np.sin(2 * np.pi * 3 * f * t))
            tone2 = np.sin(2 * np.pi * (f + det) * t)
            out[t0:t0 + L, 0] += (tone * env * 0.12).astype(np.float32)
            out[t0:t0 + L, 1] += ((0.7 * tone + 0.3 * tone2) * env * 0.12).astype(np.float32)
        t0 += chord_len
        i += 1
    # biraz yankı (basit geri besleme gecikmesi)
    d = int(SR * 0.37)
    for _ in range(3):
        out[d:] += out[:-d] * 0.28
    return out


def _loop_to(x: np.ndarray, n: int, xf: int) -> np.ndarray:
    """Kaydı çapraz geçişle (xf örnek) uç uca ekleyerek n örneğe uzatır."""
    ramp = np.linspace(0, 1, xf, dtype=np.float32)[:, None]
    parts, have = [x[:-xf]], len(x) - xf
    tail = x[-xf:]
    while have < n:
        parts.append(tail * (1 - ramp) + x[:xf] * ramp)
        parts.append(x[xf:-xf])
        have += len(x) - xf
        tail = x[-xf:]
    return np.concatenate(parts)[:n]


def file_layer(n, path):
    """Kayıttan katman (Freesound CC0): ffmpeg ile 44.1k stereo'ya çevrilir, çapraz geçişle döngülenir."""
    raw = subprocess.run(["ffmpeg", "-v", "error", "-i", path, "-f", "f32le", "-ac", "2", "-ar", str(SR), "-"],
                         check=True, capture_output=True).stdout
    x = np.frombuffer(raw, dtype=np.float32).reshape(-1, 2).copy()
    if len(x) < SR * 6:
        return np.zeros((n, 2), dtype=np.float32)
    x /= (np.sqrt(np.mean(x ** 2)) + 1e-9)
    return _loop_to(x, n, min(SR * 3, len(x) // 4))


GEN = {"rain": rain, "rain_window": lambda n, r, **k: rain(n, r, k.get("intensity", "medium"), True),
       "thunder": thunder, "fire": fire, "wind": wind, "ocean": ocean, "stream": stream, "pad": pad}


def build(spec: dict, seconds: float) -> np.ndarray:
    rng = np.random.default_rng(int(spec.get("seed", 1)))
    n = int(seconds * SR) + SR * 4          # dikiş için 4 sn fazladan
    mix = np.zeros((n, 2), dtype=np.float32)
    for layer in spec.get("layers", []):
        t = layer.get("type")
        lvl = float(layer.get("level", 0.6))
        if t in ("brown_noise", "pink_noise", "white_noise"):
            color = {"brown_noise": 2.0, "pink_noise": 1.0, "white_noise": 0.0}[t]
            x = _shaped_noise(n, rng, color=color, lo=20, hi=16000)
        elif t == "file":
            x = file_layer(n, layer["path"])
        elif t in GEN:
            # Ajan katmana fazladan alan koyabilir (ör. yağmura "key"): yalnızca üretecin kabul ettiklerini geçir
            accepted = inspect.signature(GEN[t]).parameters
            kw = {k: v for k, v in layer.items() if k in ("intensity", "every", "key", "mood") and k in accepted}
            try:
                x = GEN[t](n, rng, **kw)
            except (TypeError, ValueError, KeyError):
                x = GEN[t](n, rng)            # geçersiz değer: varsayılanla üret, işi düşürme
        else:
            continue
        x = x / (np.sqrt(np.mean(x ** 2)) + 1e-9)
        mix += x * lvl * 0.12
    # dikişsiz döngü: son 4 sn başlangıca çapraz geçişle bindirilir
    k = SR * 4
    ramp = np.linspace(0, 1, k, dtype=np.float32)[:, None]
    head = mix[:k].copy()
    mix = mix[k:]
    mix[-k:] = mix[-k:] * (1 - ramp) + head * ramp
    # yumuşak sınırlayıcı + hedef seviye (~ -18 LUFS civarı, uyku için sakin)
    peak = np.percentile(np.abs(mix), 99.9) + 1e-9
    mix = np.tanh(mix / peak * 1.2) * 0.5
    return mix


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--spec", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--seconds", type=float, default=900)
    a = ap.parse_args()
    spec = json.load(open(a.spec, encoding="utf-8"))
    x = build(spec, a.seconds)
    sf.write(a.out, x, SR, subtype="PCM_16")
    print(f"[soundscape] {a.out}: {len(x) / SR:.0f} sn, {len(spec.get('layers', []))} katman", flush=True)


if __name__ == "__main__":
    main()
