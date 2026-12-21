"""
Blok shortlar için ses: neşeli kısa müzik + olay efektleri (iş sesi, "pop", "ding", geçiş "whoosh").
Tamamı kodla sentezlenir (telif yok). Konuya göre iş sesi: cooking → cızırtı, building → çekiç, water → şıpırtı.
Kullanım: python sfx.py meta.json out.wav [theme]
"""
import json, math, sys
import numpy as np
import soundfile as sf

SR = 48000

def env(n, a=0.005, r=0.2):
    t = np.arange(n) / SR
    return np.minimum(1, t / max(a, 1e-4)) * np.exp(-t / max(r, 1e-4))

def tone(freq, dur, kind="sine", r=0.25, a=0.004):
    n = int(dur * SR); t = np.arange(n) / SR
    ph = 2 * np.pi * freq * t
    if kind == "square": w = np.sign(np.sin(ph)) * 0.6
    elif kind == "tri": w = 2 / np.pi * np.arcsin(np.sin(ph))
    else: w = np.sin(ph)
    return w * env(n, a, r)

def noise(dur, rng, lp=None):
    x = rng.standard_normal(int(dur * SR))
    if lp:  # tek kutuplu alçak geçiren
        a = math.exp(-2 * math.pi * lp / SR); y = np.empty_like(x); acc = 0.0
        for i in range(len(x)): acc = a * acc + (1 - a) * x[i]; y[i] = acc
        x = y / (np.abs(y).max() + 1e-9)
    return x

def add(buf, x, at, gain=1.0):
    i = int(at * SR)
    if i >= len(buf): return
    x = x[: len(buf) - i]
    buf[i:i + len(x)] += x * gain

def pop(rng):
    n = int(0.12 * SR); t = np.arange(n) / SR
    f = 900 * np.exp(-t * 25) + 250
    return np.sin(2 * np.pi * np.cumsum(f) / SR) * env(n, 0.001, 0.05)

def ding():
    return sum(tone(f, 0.9, "sine", 0.35) * g for f, g in ((1568, 0.6), (2093, 0.35), (3136, 0.15)))

def whoosh(rng):
    n = int(0.45 * SR); x = rng.standard_normal(n)
    sweep = np.sin(np.linspace(0, np.pi, n)) ** 2
    return np.convolve(x, np.ones(24) / 24, "same") * sweep * 0.8

def work_hit(theme, rng):
    if theme == "cooking":   # kısa cızırtı
        n = int(0.09 * SR); return rng.standard_normal(n) * env(n, 0.002, 0.04) * 0.5
    if theme == "water":
        return tone(rng.uniform(600, 1200), 0.07, "sine", 0.03) * 0.7
    # building: tahta tok sesi
    return (tone(180, 0.08, "tri", 0.03) + noise(0.08, rng) * env(int(0.08 * SR), 0.001, 0.015) * 0.3) * 0.8

def music(seconds, rng, bpm=124):
    """Neşeli 4 akor döngüsü (I–V–vi–IV) + zıplayan bas + kısa tını arpej."""
    buf = np.zeros(int((seconds + 1) * SR))
    beat = 60 / bpm
    root = 261.63 * 2 ** (rng.choice([0, 2, 5, 7]) / 12)
    prog = [0, 7, 9, 5]
    major = [0, 4, 7]; minor = [0, 3, 7]
    t = 0.0; bar = 0
    while t < seconds:
        deg = prog[bar % 4]; chord = minor if deg == 9 else major
        base = root * 2 ** (deg / 12)
        add(buf, tone(base / 2, beat * 3.6, "tri", beat * 1.5) * 0.35, t)          # bas
        add(buf, tone(base / 2, beat * 0.9, "tri", beat * 0.4) * 0.25, t + beat * 2)
        for k in range(8):                                                          # arpej
            f = base * 2 ** (chord[k % 3] / 12) * (2 if k >= 4 else 1)
            add(buf, tone(f, beat * 0.45, "square", 0.08) * 0.09, t + k * beat / 2)
        for k in range(4):                                                          # hafif davul
            add(buf, noise(0.05, rng) * env(int(0.05 * SR), 0.001, 0.01) * (0.25 if k % 2 else 0.12), t + k * beat)
            if k % 2 == 0: add(buf, tone(70, 0.18, "sine", 0.07) * 0.6, t + k * beat)
        t += beat * 4; bar += 1
    return buf

def build(meta, theme="building", seed=1):
    rng = np.random.default_rng(seed)
    total = float(meta["seconds"]) + 0.6
    buf = music(total, rng) * 0.55
    for i, p in enumerate(meta["parts"]):
        if i: add(buf, whoosh(rng), p["start"] - 0.15, 0.5)
        w0, w1 = p["work"]
        step = max(0.09, 0.36 / p.get("speed", 1))
        t = w0 + 0.15
        while t < w1:
            add(buf, work_hit(theme, rng), t, 0.55); t += step * rng.uniform(0.85, 1.15)
        add(buf, pop(rng), p["pop"], 0.8)
        add(buf, ding(), p["pop"] + 0.05, 0.45 + 0.15 * (i == len(meta["parts"]) - 1))
    buf = buf[: int(total * SR)]
    fade = int(0.5 * SR); buf[-fade:] *= np.linspace(1, 0, fade)
    buf /= max(1e-6, np.abs(buf).max() / 0.85)
    return np.stack([buf, buf], axis=1).astype(np.float32)

if __name__ == "__main__":
    meta = json.load(open(sys.argv[1]))
    theme = sys.argv[3] if len(sys.argv) > 3 else "building"
    sf.write(sys.argv[2], build(meta, theme, int(meta.get("seed", 1))), SR)
    print("[sfx] ok", sys.argv[2])
