/**
 * Kanal şablonlarıyla YouTube kapağı (1280×720) üretir.
 *
 * Viral kapak araştırmasından uygulanan kurallar:
 *  - tek güçlü odak: gerçek fotoğraf (kişi/yer/afiş) karenin ~yarısında, yazı karşı tarafta
 *  - en fazla 3 kelime, telefonda okunacak kadar büyük; bir kelime vurgu renginde
 *  - koyu zemin üstünde parlak yazı (yüksek kontrast), kalın kontur + gölge
 *  - her kanalın sabit renk/yerleşim imzası (izleyici kanalı kapaktan tanısın)
 *
 * Şablonlar: tarih (Bulanık Tarih), ekran (Şeffaf Ekran), gundem (Öz Gündem), futbol.
 */
import { createCanvas, loadImage, GlobalFonts } from "@napi-rs/canvas";
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

const W = 1280, H = 720;

const FONTS = {
  Anton: "ofl/anton/Anton-Regular.ttf",
  "Archivo Black": "ofl/archivoblack/ArchivoBlack-Regular.ttf",
  Cinzel: "ofl/cinzel/Cinzel%5Bwght%5D.ttf",
};

/** Google Fonts deposundan yazı tiplerini bir kez indirip kaydeder (Kaggle'da her oturumda). */
export async function ensureFonts(dir) {
  await mkdir(dir, { recursive: true });
  for (const [family, rel] of Object.entries(FONTS)) {
    const file = path.join(dir, path.basename(decodeURIComponent(rel)));
    if (!existsSync(file)) {
      const r = await fetch(`https://raw.githubusercontent.com/google/fonts/main/${rel}`);
      if (!r.ok) throw new Error(`yazı tipi indirilemedi: ${family} ${r.status}`);
      await writeFile(file, Buffer.from(await r.arrayBuffer()));
    }
    if (!GlobalFonts.families.some((f) => f.family === family)) GlobalFonts.registerFromPath(file, family);
  }
}

export const STYLE_BY_SLUG = { "gizem-tarih": "tarih", "dizi-film": "ekran", "turkiye-gundem": "gundem", "futbol-spor": "futbol" };

const STYLES = {
  tarih: {
    font: "Cinzel", weight: 700, color: "#F3E7CF", accent: "#E8B954", stroke: "#0B0806",
    tagBg: "#A3241C", tagFg: "#FFFFFF", brand: "BULANIK TARİH", brandColor: "#E8B954",
    grade: { dark: 0.35, tint: "rgba(70,45,20,0.28)" }, side: "left", upper: true, maxLines: 3,
  },
  ekran: {
    font: "Anton", weight: 400, color: "#FFFFFF", accent: "#7FD3FF", stroke: "#05080C",
    tagBg: "#7FD3FF", tagFg: "#05080C", brand: "ŞEFFAF EKRAN", brandColor: "#7FD3FF",
    grade: { dark: 0.15, tint: "rgba(10,25,45,0.18)" }, side: "left", upper: true, maxLines: 3,
  },
  gundem: {
    font: "Archivo Black", weight: 400, color: "#FFFFFF", accent: "#111111", accentBg: "#FFFFFF", stroke: null,
    tagBg: "#111111", tagFg: "#FFFFFF", brand: "ÖZ GÜNDEM", brandColor: "#FFFFFF",
    grade: { dark: 0.08, tint: null }, side: "panel", upper: true, maxLines: 4,
  },
  futbol: {
    font: "Anton", weight: 400, color: "#FFFFFF", accent: "#FFD400", stroke: "#000000",
    tagBg: "#FFD400", tagFg: "#000000", brand: "", brandColor: "#FFD400",
    grade: { dark: 0.12, tint: null, saturate: true }, side: "left", upper: true, maxLines: 3,
  },
};

const up = (s) => s.toLocaleUpperCase("tr-TR");

/** Vurgu kelimesi: rakam içeren kelime, yoksa en uzun kelime. */
function pickHighlight(words, hint) {
  if (hint) {
    const i = words.findIndex((w) => up(w) === up(hint));
    if (i >= 0) return i;
  }
  const d = words.findIndex((w) => /\d/.test(w));
  if (d >= 0) return d;
  let best = 0;
  words.forEach((w, i) => { if (w.length > words[best].length) best = i; });
  return best;
}

function drawCover(ctx, img, x, y, w, h, focusX = 0.5) {
  const s = Math.max(w / img.width, h / img.height);
  const sw = w / s, sh = h / s;
  const sx = Math.max(0, Math.min(img.width - sw, img.width * focusX - sw / 2));
  const sy = Math.max(0, (img.height - sh) * 0.35); // yüzler genelde üst üçte
  ctx.drawImage(img, sx, sy, sw, sh, x, y, w, h);
}

/** Kelimeleri kutuya en büyük yazı boyutuyla satırlara böler. */
function fitLines(ctx, st, words, boxW, boxH) {
  for (let size = 190; size >= 48; size -= 4) {
    ctx.font = `${st.weight} ${size}px "${st.font}"`;
    const space = ctx.measureText(" ").width;
    const lines = [];
    let cur = [];
    let curW = 0;
    for (let i = 0; i < words.length; i++) {
      const ww = ctx.measureText(words[i]).width;
      if (cur.length && curW + space + ww > boxW) { lines.push(cur); cur = []; curW = 0; }
      cur.push(i); curW += (cur.length > 1 ? space : 0) + ww;
    }
    if (cur.length) lines.push(cur);
    const lh = size * 1.02;
    const widest = Math.max(...lines.map((l) => ctx.measureText(l.map((i) => words[i]).join(" ")).width));
    if (lines.length <= st.maxLines && lines.length * lh <= boxH && widest <= boxW) return { size, lines, lh };
  }
  ctx.font = `${st.weight} 48px "${st.font}"`;
  return { size: 48, lines: [words.map((_, i) => i)], lh: 50 };
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}

function drawTag(ctx, st, text, x, y) {
  if (!text) return;
  ctx.font = `400 34px "Anton"`;
  const t = up(text).slice(0, 18);
  const w = ctx.measureText(t).width + 36;
  ctx.fillStyle = st.tagBg;
  roundRect(ctx, x, y, w, 56, 6); ctx.fill();
  ctx.fillStyle = st.tagFg; ctx.textBaseline = "middle";
  ctx.fillText(t, x + 18, y + 30);
}

/**
 * @param {{style: string, bg?: string|null, text: string, highlight?: string, tag?: string, out: string, fontsDir: string}} o
 */
export async function renderThumbnail(o) {
  await ensureFonts(o.fontsDir);
  const st = STYLES[o.style] || STYLES.ekran;
  const c = createCanvas(W, H);
  const ctx = c.getContext("2d");
  let img = null;
  try { if (o.bg) img = await loadImage(o.bg); } catch { img = null; }

  // 1) zemin
  ctx.fillStyle = "#0B0F14"; ctx.fillRect(0, 0, W, H);
  if (st.side === "panel") {
    // Öz Gündem: sağda fotoğraf, solda eğik kırmızı panel
    if (img) drawCover(ctx, img, 430, 0, W - 430, H, 0.5);
    ctx.fillStyle = "#D7261E";
    ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(600, 0); ctx.lineTo(500, H); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
    ctx.fillStyle = "#111111"; ctx.fillRect(0, H - 64, W, 64);
  } else if (img) {
    drawCover(ctx, img, 0, 0, W, H, 0.62);   // odak sağa: yazıya sol yer kalsın
  }
  if (img && st.grade.saturate) {
    ctx.globalCompositeOperation = "saturation"; ctx.fillStyle = "hsl(0,90%,50%)"; ctx.globalAlpha = 0.25;
    ctx.fillRect(0, 0, W, H); ctx.globalAlpha = 1; ctx.globalCompositeOperation = "source-over";
  }
  if (st.grade.tint && st.side !== "panel") { ctx.fillStyle = st.grade.tint; ctx.fillRect(0, 0, W, H); }
  if (st.side !== "panel") {
    // sol tarafa koyu geçiş (yazı okunurluğu) + kenar kararması
    const g = ctx.createLinearGradient(0, 0, W * 0.75, 0);
    g.addColorStop(0, `rgba(0,0,0,${0.78 + st.grade.dark * 0.2})`);
    g.addColorStop(0.55, `rgba(0,0,0,${0.35 + st.grade.dark})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const v = ctx.createRadialGradient(W * 0.62, H * 0.5, H * 0.35, W * 0.5, H * 0.5, W * 0.75);
    v.addColorStop(0, "rgba(0,0,0,0)"); v.addColorStop(1, `rgba(0,0,0,${0.45 + st.grade.dark})`);
    ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
  }
  if (o.style === "futbol") {
    ctx.fillStyle = st.accent;
    ctx.beginPath(); ctx.moveTo(0, H - 26); ctx.lineTo(W, H - 90); ctx.lineTo(W, H - 64); ctx.lineTo(0, H); ctx.closePath(); ctx.fill();
  }

  // 2) yazı
  const words = up(o.text || "").replace(/\s+/g, " ").trim().split(" ").filter(Boolean).slice(0, 5);
  if (words.length) {
    const hi = pickHighlight(words, o.highlight);
    const box = st.side === "panel" ? { x: 48, y: 120, w: 450, h: 470 } : { x: 64, y: 120, w: 700, h: 500 };
    const { lines, lh, size } = fitLines(ctx, st, words, box.w, box.h);
    const totalH = lines.length * lh;
    let y = box.y + (box.h - totalH) / 2 + lh * 0.82;
    ctx.textBaseline = "alphabetic"; ctx.lineJoin = "round";
    for (const line of lines) {
      let x = box.x;
      ctx.font = `${st.weight} ${size}px "${st.font}"`;
      const space = ctx.measureText(" ").width;
      for (const i of line) {
        const w = words[i];
        const ww = ctx.measureText(w).width;
        if (i === hi && st.accentBg) {
          ctx.fillStyle = st.accentBg;
          ctx.fillRect(x - 10, y - size * 0.82, ww + 20, size * 0.98);
        }
        if (st.stroke) {
          ctx.shadowColor = "rgba(0,0,0,0.6)"; ctx.shadowBlur = 18; ctx.shadowOffsetY = 6;
          ctx.strokeStyle = st.stroke; ctx.lineWidth = Math.max(8, size * 0.09); ctx.strokeText(w, x, y);
          ctx.shadowColor = "transparent";
        }
        ctx.fillStyle = i === hi ? st.accent : st.color;
        ctx.fillText(w, x, y);
        x += ww + space;
      }
      y += lh;
    }
  }

  // 3) etiket + kanal imzası
  drawTag(ctx, st, o.tag, st.side === "panel" ? 48 : 64, 44);
  if (st.brand) {
    ctx.font = `400 28px "Anton"`; ctx.fillStyle = st.brandColor; ctx.textBaseline = "middle";
    if (st.side === "panel") ctx.fillText(st.brand, 48, H - 32);
    else { ctx.globalAlpha = 0.9; ctx.fillText(st.brand, W - ctx.measureText(st.brand).width - 40, H - 40); ctx.globalAlpha = 1; }
  }

  await writeFile(o.out, await c.encode("jpeg", 92));
  return o.out;
}
