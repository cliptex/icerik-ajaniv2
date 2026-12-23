// İçerik Ajanı — render + YouTube yükleme worker'ı
// GitHub Actions'ta çalışır (bkz. .github/workflows/worker.yml). Gereken: ffmpeg, Node 20+.
//
// Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, PEXELS_API_KEY (ops.),
//      MAX_UPLOAD_MB (varsayılan 48 — Supabase Free limiti 50MB),
//      YOUTUBE_UPLOAD_ENABLED=true, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET

import { createClient } from "@supabase/supabase-js";
import { spawn } from "node:child_process";
import { mkdtemp, writeFile, readFile, rm, stat, appendFile, open as fsOpen } from "node:fs/promises";
import { tmpdir, cpus } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderThumbnail, STYLE_BY_SLUG } from "./thumbnail.mjs";

const sb = process.env.SUPABASE_URL
  ? createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } })
  : null;
const BUCKET = "media";
const PEXELS = process.env.PEXELS_API_KEY;
const PIXABAY = process.env.PIXABAY_API_KEY;
const MAX_MB = Number(process.env.MAX_UPLOAD_MB || 48);
const TIME_BUDGET_MS = Number(process.env.TIME_BUDGET_MIN || 150) * 60 * 1000;
const IS_WIN = process.platform === "win32";
// Altyazı (libass) font adı ve drawtext font parametresi — Windows'ta Arial, Linux'ta DejaVu
const FONT = IS_WIN ? "Arial" : "DejaVu Sans";
const DRAWFONT = IS_WIN ? "fontfile='C\\:/Windows/Fonts/arialbd.ttf'" : `font='${FONT}'`;
const started = Date.now();

const LOG_FILE = process.env.WORKER_LOG || "";
const log = (...a) => {
  const line = [new Date().toISOString().slice(11, 19), ...a].join(" ");
  console.log(line);
  if (LOG_FILE) appendFile(LOG_FILE, line + "\n").catch(() => {});
};

/* ───────────── yardımcılar ───────────── */

function run(cmd, args, { quiet = true, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"], cwd });
    let out = "", err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("close", (code) => {
      if (code === 0) return resolve(out);
      reject(new Error(`${cmd} ${code}: ${err.slice(-1500)}`));
    });
    if (!quiet) p.stderr.pipe(process.stderr);
  });
}
const FFMPEG = process.env.FFMPEG || "ffmpeg";
const FFPROBE = process.env.FFPROBE || "ffprobe";
// cwd verilirse filtrelerdeki dosyalar (altyazı, yazı dosyası, concat listesi) çıplak adla verilir:
// Windows'ta "C:\..." yollarındaki ':' ffmpeg filtre sözdizimini bozar.
// Dizüstü ısınmasın: tüm ağır işler sınırlı iş parçacığıyla (WORKER_THREADS, varsayılan çekirdeklerin 1/4'ü, en az 2)
// Kaggle'da makine yalnızca bize ait: tüm çekirdekleri kullan; laptopta ısınmasın diye çeyreği
const THREADS = String(Number(process.env.WORKER_THREADS) || (process.env.KAGGLE_KERNEL_RUN_TYPE || process.env.KAGGLE_URL_BASE
  ? cpus().length : Math.max(2, Math.floor(cpus().length / 4))));
const ffmpeg = (args, cwd) => {
  // -threads çıkış dosyası seçeneğidir: son argümanın (çıkış yolu) hemen önüne koy
  const a = [...args];
  a.splice(a.length - 1, 0, "-threads", THREADS);
  return run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-y", "-filter_threads", THREADS, ...a], { cwd });
};
const B = (p) => path.basename(p);

/**
 * Konuşma seviyesi (dB): 50 ms'lik pencerelerin RMS değerlerinin 90. yüzdeliği.
 * Ortalama kullanılmaz — uzun hışırtılı boşluklar ortalamayı aşağı çekip eşiği bozuyordu.
 */
async function speechDb(file, dir) {
  const meta = path.join(dir, `rms-${path.basename(file)}.txt`);
  await run(FFMPEG, ["-hide_banner", "-loglevel", "error", "-i", file, "-af",
    `aresample=48000,asetnsamples=n=2400:p=0,astats=metadata=1:reset=1,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=${B(meta)}`,
    "-f", "null", "-"], { cwd: dir });
  const vals = (await readFile(meta, "utf8")).split("\n").filter((l) => l.includes("RMS_level"))
    .map((l) => Number(l.split("=")[1])).filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return vals.length ? vals[Math.floor(vals.length * 0.9)] : null;
}

async function duration(file) {
  const out = await run(FFPROBE, ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file]);
  return Number(out.trim());
}

async function download(storagePath, dest) {
  const { data, error } = await sb.storage.from(BUCKET).download(storagePath);
  if (error) throw new Error(`indirme ${storagePath}: ${error.message}`);
  await writeFile(dest, Buffer.from(await data.arrayBuffer()));
  return dest;
}

async function upload(storagePath, file, contentType) {
  const body = await readFile(file);
  const { error } = await sb.storage.from(BUCKET).upload(storagePath, body, { contentType, upsert: true });
  if (error) throw new Error(`yükleme ${storagePath}: ${error.message}`);
  return storagePath;
}

async function fetchFile(url, dest) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${r.status} ${url}`);
  await writeFile(dest, Buffer.from(await r.arrayBuffer()));
  return dest;
}

/* ───────────── stok video (Pexels / Pixabay) ─────────────
 * Her sorgu için birkaç aday alınır ve puanlanır: sorgu kelimelerinin etiket/URL'de geçmesi (ilgi),
 * çözünürlük (HD tercih), yön uyumu, popülerlik (beğeni/indirme → genelde daha estetik çekim) ve süre.
 * Aynı klip videoda ikinci kez kullanılmaz; sorgu başına en fazla 2 klip alınır (çeşitlilik). */

const usedVideoIds = new Set();
const STOP = new Set(["the", "a", "an", "of", "in", "on", "and", "with", "at", "to", "for", "slow", "motion", "close", "up", "shot", "view"]);
const words = (q) => q.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !STOP.has(w));

function relevance(queryWords, text) {
  if (!queryWords.length) return 0;
  const t = text.toLowerCase();
  return queryWords.filter((w) => t.includes(w)).length / queryWords.length; // 0..1
}

function scoreClip({ rel, width, height, orientation, popularity, duration }) {
  const portrait = height > width;
  const wantPortrait = orientation === "portrait";
  const res = Math.min(Math.max(width, height), 1920) / 1920;               // 0..1
  const orient = portrait === wantPortrait ? 1 : wantPortrait ? 0.35 : 0.6;   // dikeyde yatay klip kırpılır
  const pop = Math.min(Math.log10(1 + popularity) / 4, 1);                   // 0..1
  const dur = duration >= 6 ? 1 : duration >= 4 ? 0.6 : 0.2;
  return rel * 3 + res * 1.2 + orient * 1.5 + pop * 1 + dur * 0.5;
}

async function pexelsCandidates(q, orientation) {
  if (!PEXELS) return [];
  const u = `https://api.pexels.com/videos/search?${new URLSearchParams({ query: q, orientation, size: "medium", per_page: "15" })}`;
  const r = await fetch(u, { headers: { Authorization: PEXELS } });
  if (!r.ok) { log("pexels", r.status, q); return []; }
  const { videos = [] } = await r.json();
  const qw = words(q);
  const target = orientation === "portrait" ? 1080 : 1920;
  return videos.map((v, rank) => {
    const files = (v.video_files || []).filter((f) => f.file_type === "video/mp4" && f.width && f.height);
    // hedefe en yakın ama hedeften küçük olmayan dosyayı tercih et (4K indirme yükünden kaçın)
    files.sort((a, b) => {
      const da = Math.abs(Math.max(a.width, a.height) - target), db_ = Math.abs(Math.max(b.width, b.height) - target);
      return da - db_;
    });
    const f = files[0];
    if (!f) return null;
    return {
      id: `px-${v.id}`, url: f.link, width: f.width, height: f.height, duration: v.duration || 0,
      // Pexels etiket vermez; sayfa adresindeki slug ilgiyi gösterir, sıralama da ilgiyle gelir
      rel: Math.max(relevance(qw, v.url || ""), 1 - rank / 15 * 0.6),
      popularity: 0,
    };
  }).filter(Boolean);
}

async function pixabayCandidates(q, orientation) {
  if (!PIXABAY) return [];
  const u = `https://pixabay.com/api/videos/?${new URLSearchParams({
    key: PIXABAY, q: q.slice(0, 100), video_type: "film", safesearch: "true", per_page: "20", order: "popular",
  })}`;
  const r = await fetch(u);
  if (!r.ok) { log("pixabay", r.status, q); return []; }
  const { hits = [] } = await r.json();
  const qw = words(q);
  const want = orientation === "portrait" ? 1080 : 1920;
  return hits.map((v) => {
    const opts = [v.videos?.large, v.videos?.medium, v.videos?.small].filter((x) => x?.url && x.width);
    // yatayda 1920'ye en yakın, dikeyde 1080 genişliğe yetecek en küçük dosya
    opts.sort((a, b) => Math.abs(Math.max(a.width, a.height) - want) - Math.abs(Math.max(b.width, b.height) - want));
    const f = opts[0];
    if (!f) return null;
    return {
      id: `pb-${v.id}`, url: f.url, width: f.width, height: f.height, duration: v.duration || 0,
      rel: relevance(qw, `${v.tags || ""} ${v.pageURL || ""}`),
      popularity: (v.likes || 0) * 10 + (v.downloads || 0),
      credit: v.user,
    };
  }).filter(Boolean);
}

/** Sorgu sırasını koruyarak her sorgudan en iyi 1-2 klibi indirir. */
async function stockClips(queries, orientation, want, dir) {
  const files = [];
  const perQuery = queries.length >= want ? 1 : 2;
  for (const q of queries) {
    if (files.length >= want) break;
    let cands = [];
    try {
      cands = PEXELS ? await pexelsCandidates(q, orientation) : [];
      if (!cands.length) cands = await pixabayCandidates(q, orientation);
    } catch (e) { log("stok arama", q, e.message); continue; }
    const ranked = cands
      .filter((c) => !usedVideoIds.has(c.id) && c.duration >= 3)
      .map((c) => ({ ...c, score: scoreClip({ ...c, orientation }) }))
      .filter((c) => c.rel > 0 || cands.length <= 3)   // hiçbir kelimesi tutmayan klibi alma
      .sort((a, b) => b.score - a.score);
    let took = 0;
    for (const c of ranked) {
      if (took >= perQuery || files.length >= want) break;
      const dest = path.join(dir, `${c.id}.mp4`);
      try {
        await fetchFile(c.url, dest);
        usedVideoIds.add(c.id);
        files.push({ file: dest, dur: c.duration });
        took++;
      } catch (e) { log("stok indirme", e.message); }
    }
  }
  if (!files.length && !(stockClips._retry)) {
    // hiçbir aday ilgili bulunmadıysa ilgi filtresi olmadan bir kez daha dene (düz renk ekran yerine)
    stockClips._retry = true;
    try { return await stockClipsLoose(queries, orientation, want, dir); } finally { stockClips._retry = false; }
  }
  return files;
}

async function stockClipsLoose(queries, orientation, want, dir) {
  const files = [];
  for (const q of queries) {
    if (files.length >= want) break;
    let cands = [];
    try { cands = PEXELS ? await pexelsCandidates(q, orientation) : await pixabayCandidates(q, orientation); }
    catch { continue; }
    const c = cands.filter((x) => !usedVideoIds.has(x.id) && x.duration >= 3)
      .sort((a, b) => scoreClip({ ...b, orientation }) - scoreClip({ ...a, orientation }))[0];
    if (!c) continue;
    const dest = path.join(dir, `${c.id}.mp4`);
    try { await fetchFile(c.url, dest); usedVideoIds.add(c.id); files.push({ file: dest, dur: c.duration }); }
    catch (e) { log("stok indirme", e.message); }
  }
  return files;
}

/* ───────────── gerçek fotoğraflar (Wikimedia Commons / TMDB) ─────────────
 * Stok video konuyu genel anlatır; plan'daki `entities` (yer, kişi, eser, olay, dizi/film adı) için
 * gerçek fotoğraf aranır ve Ken Burns hareketiyle araya konur. Commons serbest lisanslıdır (atıf gerekir);
 * TMDB yalnızca TMDB_API_KEY verilmişse dizi/film afiş ve sahne görselleri için kullanılır. */

const TMDB = process.env.TMDB_API_KEY;
// Wikimedia, iletişim bilgili User-Agent ister; vermeyen istemcileri hız sınırına sokuyor
const UA = "IcerikAjaniBot/1.0 (https://github.com/cliptex/icerik-ajaniv2; YouTube video worker)";
const usedImages = new Set();
let imageCredits = [];
let thumbPhotos = [];
const stripHtml = (x) => String(x || "").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();

async function commonsImages(q, max = 2) {
  const u = `https://commons.wikimedia.org/w/api.php?${new URLSearchParams({
    action: "query", format: "json", generator: "search", gsrsearch: `${q} filetype:bitmap`, gsrnamespace: "6",
    gsrlimit: "12", prop: "imageinfo", iiprop: "url|size|extmetadata|mime", iiurlwidth: "1920",
  })}`;
  const r = await fetch(u, { headers: { "User-Agent": UA } });
  if (!r.ok) { log("commons", r.status, q); return []; }
  const pages = Object.values((await r.json()).query?.pages || {}).sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
  const qw = q.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const out = [];
  for (const pg of pages) {
    const ii = pg.imageinfo?.[0];
    if (!ii || !/jpeg|png|webp/.test(ii.mime || "")) continue;
    if (Math.max(ii.width, ii.height) < 900) continue;          // küçük/ikon görseller olmasın
    const md = ii.extmetadata || {};
    const lic = stripHtml(md.LicenseShortName?.value);
    if (!lic || /fair use|non-free/i.test(lic)) continue;
    // başlıkta aranan ismin en az bir kelimesi geçsin (alakasız sonuçları ele)
    const title = String(pg.title || "").toLowerCase();
    if (qw.length && !qw.some((w) => title.includes(w))) continue;
    if (usedImages.has(pg.title)) continue;
    out.push({ id: pg.title, url: ii.thumburl || ii.url, credit: {
      title: String(pg.title).replace(/^File:/, ""), author: stripHtml(md.Artist?.value).slice(0, 80) || "bilinmiyor",
      license: lic, source: ii.descriptionurl } });
    if (out.length >= max) break;
  }
  return out;
}

async function tmdbImages(q, max = 3) {
  if (!TMDB) return [];
  const auth = TMDB.length > 40 ? { headers: { Authorization: `Bearer ${TMDB}` } } : {};
  const key = TMDB.length > 40 ? "" : `&api_key=${TMDB}`;
  const s = await fetch(`https://api.themoviedb.org/3/search/multi?query=${encodeURIComponent(q)}&language=tr-TR${key}`, auth);
  if (!s.ok) { log("tmdb", s.status, q); return []; }
  const hit = ((await s.json()).results || []).find((x) => x.media_type === "tv" || x.media_type === "movie");
  if (!hit) return [];
  const im = await fetch(`https://api.themoviedb.org/3/${hit.media_type}/${hit.id}/images?include_image_language=null,en,tr${key}`, auth);
  if (!im.ok) return [];
  const { backdrops = [], posters = [] } = await im.json();
  const pick = [...backdrops.slice(0, max), ...posters.slice(0, 1)];
  return pick.filter((x) => !usedImages.has(x.file_path)).slice(0, max).map((x) => ({
    id: x.file_path, url: `https://image.tmdb.org/t/p/original${x.file_path}`,
    credit: { title: hit.title || hit.name, author: "TMDB", license: "tanıtım görseli", source: `https://www.themoviedb.org/${hit.media_type}/${hit.id}` },
  }));
}

/** Bölümün varlıkları için en fazla `want` gerçek fotoğraf indirir. */
async function entityPhotos(entities, want, dir) {
  const files = [];
  for (const e of entities || []) {
    if (files.length >= want) break;
    let cands = [];
    try { cands = [...await tmdbImages(e, 2), ...await commonsImages(e, 2)]; }
    catch (err) { log("foto arama", e, err.message); continue; }
    for (const c of cands) {
      if (files.length >= want) break;
      const dest = path.join(dir, `img-${usedImages.size}-${files.length}${/\.png$/i.test(c.url) ? ".png" : ".jpg"}`);
      try {
        const r = await fetch(c.url, { headers: { "User-Agent": UA } });
        if (!r.ok) throw new Error(String(r.status));
        await writeFile(dest, Buffer.from(await r.arrayBuffer()));
        usedImages.add(c.id);
        imageCredits.push(c.credit);
        thumbPhotos.push(dest);   // kapak arka planı için (ilk bulunan = hook'un fotoğrafı)
        files.push({ file: dest, image: true });
      } catch (err) { log("foto indirme", err.message); }
    }
  }
  return files;
}

/* ───────────── altyazı (ASS) ───────────── */

function assTime(t) {
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), s = (t % 60).toFixed(2);
  return `${h}:${String(m).padStart(2, "0")}:${s.padStart(5, "0")}`;
}

function buildAss(segments, { w, h, vertical }) {
  const size = vertical ? 74 : 56;
  const marginV = vertical ? 520 : 70;
  const head = `[Script Info]
ScriptType: v4.00+
PlayResX: ${w}
PlayResY: ${h}
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Sub,${FONT},${size},&H00FFFFFF,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0,0,1,${vertical ? 6 : 4},1,2,80,80,${marginV},1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;
  const lines = [];
  let offset = 0;
  const per = vertical ? 4 : 7; // ekranda aynı anda kaç kelime
  for (const seg of segments) {
    const words = seg.text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
    const chunks = [];
    for (let i = 0; i < words.length; i += per) chunks.push(words.slice(i, i + per).join(" "));
    const totalChars = chunks.reduce((n, c) => n + c.length, 0) || 1;
    let t = offset;
    for (const c of chunks) {
      const d = (c.length / totalChars) * seg.dur;
      const txt = c.replace(/[{}]/g, "").replace(/\\/g, "");
      lines.push(`Dialogue: 0,${assTime(t)},${assTime(t + d)},Sub,,0,0,0,,${vertical ? txt.toLocaleUpperCase("tr-TR") : txt}`);
      t += d;
    }
    offset += seg.dur;
  }
  return head + lines.join("\n") + "\n";
}

/* ───────────── segment görüntüsü ───────────── */

const MOOD = {
  tense: "eq=contrast=1.12:saturation=0.85",
  mysterious: "eq=contrast=1.08:brightness=-0.04:saturation=0.75",
  energetic: "eq=contrast=1.08:saturation=1.2",
  sad: "eq=saturation=0.6:brightness=-0.02",
  calm: "eq=saturation=0.95",
};

async function buildSegmentVideo(seg, { w, h, orientation, dir, i }) {
  const vf = (extra = "") =>
    `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=30,setsar=1,${MOOD[seg.mood] || MOOD.calm}${extra},format=yuv420p`;
  const out = path.join(dir, `seg-${i}.mp4`);
  const shotLen = orientation === "portrait" ? 3.5 : 5;
  const nShots = Math.max(1, Math.ceil(seg.dur / shotLen));
  // Gerçek fotoğraflar (varsa) çekimlerin yaklaşık üçte biri: önce fotoğraf, sonra stok video, dönüşümlü
  const wantPhotos = seg.entities?.length ? Math.min(4, Math.max(1, Math.round(nShots / 3))) : 0;
  const photos = wantPhotos ? await entityPhotos(seg.entities, wantPhotos, dir) : [];
  const stock = await stockClips(seg.queries, orientation, Math.max(1, Math.min(nShots, 10) - photos.length), dir);
  const clips = [];
  for (let a = 0, b = 0; a < photos.length || b < stock.length;) {
    if (a < photos.length) clips.push({ ...photos[a++], dur: 6 });
    if (b < stock.length) clips.push(stock[b++]);
  }

  const shots = [];
  if (clips.length) {
    // Klip sayısı azsa çekimleri uzat: aynı klip en fazla 2 kez (farklı bölümünden) görünür
    const maxShots = clips.length * 2;
    const len0 = Math.max(shotLen, Math.min(9, seg.dur / Math.max(1, Math.min(nShots, maxShots))));
    let remaining = seg.dur, k = 0;
    while (remaining > 0.05) {
      const c = clips[k % clips.length];
      const pass = Math.floor(k / clips.length);          // 0: ilk kullanım, 1: ikinci (klibin ortasından)
      const len = Math.min(len0, remaining, Math.max(1.5, c.dur - 0.3));
      const base = pass === 0 ? 0.3 : c.dur / 2;
      const startAt = Math.max(0, Math.min(c.dur - len - 0.2, base + (pass > 1 ? (k * 1.7) % Math.max(1, c.dur - len) : 0)));
      const shot = path.join(dir, `shot-${i}-${k}.mp4`);
      if (c.image) {
        // Fotoğraf: bulanık arka plan üstünde tamamı görünür (yüz/afiş kırpılmasın) + yavaş yakınlaşma
        const n = Math.max(1, Math.round(len * 30));
        await ffmpeg(["-loop", "1", "-framerate", "30", "-t", len.toFixed(3), "-i", c.file, "-an", "-filter_complex",
          `[0:v]scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},boxblur=30:2,eq=brightness=-0.15[bg];` +
          `[0:v]scale=${w}:${h}:force_original_aspect_ratio=decrease[fg];` +
          `[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1,zoompan=z='min(zoom+0.0007,1.10)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=${w}x${h}:fps=30,` +
          `${MOOD[seg.mood] || MOOD.calm},format=yuv420p`,
          "-frames:v", String(n), "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", "30", shot]);
      } else {
        // yavaş zoom (Ken Burns) ile hareket
        await ffmpeg(["-ss", startAt.toFixed(2), "-t", len.toFixed(3), "-i", c.file, "-an",
          "-vf", vf(`,zoompan=z='min(zoom+0.0006,1.08)':d=1:s=${w}x${h}:fps=30`),
          "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", "30", shot]);
      }
      shots.push(shot);
      remaining -= len; k++;
    }
  } else {
    // Stok video yoksa: koyu arka plan + bölüm başlığı
    const tf = path.join(dir, `title-${i}.txt`);
    await writeFile(tf, seg.heading || "");
    const shot = path.join(dir, `shot-${i}-0.mp4`);
    await ffmpeg(["-f", "lavfi", "-i", `color=c=0x111827:s=${w}x${h}:d=${seg.dur.toFixed(3)}:r=30`,
      "-vf", `drawtext=${DRAWFONT}:textfile='${B(tf)}':fontcolor=white:fontsize=${Math.round(h / 14)}:x=(w-text_w)/2:y=(h-text_h)/2,format=yuv420p`,
      "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", B(shot)], dir);
    shots.push(shot);
  }

  const list = path.join(dir, `shots-${i}.txt`);
  await writeFile(list, shots.map((s) => `file '${B(s)}'`).join("\n"));
  let draw = "";
  if (seg.onScreen) {
    const tf = path.join(dir, `ost-${i}.txt`);
    await writeFile(tf, seg.onScreen);
    draw = `,drawtext=${DRAWFONT}:textfile='${B(tf)}':fontcolor=white:fontsize=${Math.round(h / 16)}:box=1:boxcolor=black@0.55:boxborderw=24:x=(w-text_w)/2:y=h*0.12:enable='between(t,0.3,4.5)'`;
  }
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", list, "-t", seg.dur.toFixed(3),
    "-vf", `setpts=PTS-STARTPTS${draw},format=yuv420p`, "-c:v", "libx264", "-preset", "veryfast", "-crf", "20", "-r", "30", out], dir);
  return out;
}

/* ───────────── render ───────────── */

async function renderVideo(segments, { vertical, dir, thumbText, thumbStyle, thumbTag, thumbHighlight }) {
  const w = vertical ? 1080 : 1920, h = vertical ? 1920 : 1080;
  const orientation = vertical ? "portrait" : "landscape";

  // 1) sesleri normalize et, süreleri ölç
  for (const [i, seg] of segments.entries()) {
    const wav = path.join(dir, `a-${i}.wav`);
    // Chatterbox bazen cümle aralarında 5-10 sn'lik hışırtılı boşluk üretiyor:
    // hafif gürültü azaltma → konuşmanın ~20 dB altındaki, 0,6 sn'den uzun kısımları 0,3 sn'ye indir
    // (doğal nefes payı kalır) → baş/son kırp. Eşik sesin kendi seviyesine göre: sabit eşik ya hışırtıyı kaçırır ya fısıltıyı keser.
    let rms = null;
    try { rms = await speechDb(seg.audioFile, dir); } catch { /* ölçülemezse varsayılan eşik */ }
    const gap = rms === null ? -42 : Math.max(-55, Math.min(-30, Math.round(rms - 22)));
    await ffmpeg(["-i", seg.audioFile, "-ac", "1", "-ar", "48000",
      "-af", "highpass=f=70,afftdn=nr=10:nf=-45:tn=1," +
        `silenceremove=stop_periods=-1:stop_duration=0.6:stop_threshold=${gap}dB:stop_silence=0.3:detection=rms,` +
        "silenceremove=start_periods=1:start_threshold=-50dB,areverse,silenceremove=start_periods=1:start_threshold=-50dB,areverse,apad=pad_dur=0.35",
      wav]);
    seg.wav = wav;
    seg.dur = await duration(wav);
  }
  const total = segments.reduce((n, s) => n + s.dur, 0);
  log(`toplam süre ${total.toFixed(1)} sn, ${segments.length} bölüm`);

  // 2) görüntü
  const segVideos = [];
  for (const [i, seg] of segments.entries()) {
    segVideos.push(await buildSegmentVideo(seg, { w, h, orientation, dir, i }));
    log(`bölüm ${i + 1}/${segments.length} hazır`);
  }

  // 3) birleştir + altyazı + loudnorm, boyut sınırına göre bitrate
  const vlist = path.join(dir, "videos.txt");
  await writeFile(vlist, segVideos.map((s) => `file '${B(s)}'`).join("\n"));
  const alist = path.join(dir, "audios.txt");
  await writeFile(alist, segments.map((s) => `file '${B(s.wav)}'`).join("\n"));
  const ass = path.join(dir, "subs.ass");
  await writeFile(ass, buildAss(segments, { w, h, vertical }));

  const totalKbps = Math.floor((MAX_MB * 8 * 1024 * 0.93) / total);
  const audioKbps = 128;
  let videoKbps = Math.min(vertical ? 6000 : 8000, totalKbps - audioKbps);
  let scale = "";
  if (!vertical && videoKbps < 1800) scale = ",scale=1280:720"; // dar bütçede 720p daha temiz görünür
  if (videoKbps < 300) throw new Error(`Video çok uzun: ${MAX_MB}MB limitine sığmıyor (MAX_UPLOAD_MB'yi artırın)`);

  const final = path.join(dir, "final.mp4");
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", vlist, "-f", "concat", "-safe", "0", "-i", alist,
    "-map", "0:v", "-map", "1:a",
    "-vf", `subtitles='${B(ass)}'${scale}`,
    "-af", "loudnorm=I=-14:TP=-1.5:LRA=11",
    "-c:v", "libx264", "-preset", "medium", "-b:v", `${videoKbps}k`, "-maxrate", `${Math.round(videoKbps * 1.4)}k`,
    "-bufsize", `${videoKbps * 2}k`, "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", `${audioKbps}k`, "-movflags", "+faststart", "-shortest", final], dir);
  log(`final: ${(await stat(final)).size / 1e6 | 0} MB, video ${videoKbps}kbps`);

  // 4) kapak görseli
  const thumb = path.join(dir, "thumb.jpg");
  const frame = path.join(dir, "thumb-frame.jpg");
  await ffmpeg(["-ss", "1", "-i", segVideos[0], "-frames:v", "1", "-q:v", "2", frame], dir);
  let made = false;
  if (!vertical && thumbStyle) {
    // Kanal şablonu: gerçek fotoğraf (yoksa videodan kare) + büyük vurgulu yazı + etiket
    try {
      await renderThumbnail({ style: thumbStyle, bg: thumbPhotos[0] || frame, text: thumbText || "", highlight: thumbHighlight,
        tag: thumbTag, out: thumb, fontsDir: path.join(HERE, ".fonts") });
      made = true;
      await noteThumb({ mode: "template", style: thumbStyle, photo: Boolean(thumbPhotos[0]) });
    } catch (e) {
      log(`şablonlu kapak üretilemedi, basit kapağa dönülüyor: ${e.message}`);
      await noteThumb({ mode: "fallback", style: thumbStyle, error: String(e.message).slice(0, 300) });
    }
  }
  if (!made) {
    const tt = path.join(dir, "thumb.txt");
    await writeFile(tt, (thumbText || "").toLocaleUpperCase("tr-TR"));
    await ffmpeg(["-i", frame, "-vf", `scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720,eq=contrast=1.15:saturation=1.25,` +
      (thumbText ? `drawtext=${DRAWFONT}:textfile='${B(tt)}':fontcolor=yellow:fontsize=110:borderw=8:bordercolor=black:x=60:y=h-text_h-70` : "null"),
      "-q:v", "2", thumb], dir);
  }

  return { final, thumb, total };
}

/** Son kapak denemelerini panelden görülebilsin diye kaydeder (best-effort). */
async function noteThumb(entry) {
  try {
    const { data } = await sb.from("app_settings").select("value").eq("key", "thumb_log").maybeSingle();
    const list = Array.isArray(data?.value) ? data.value : [];
    await sb.from("app_settings").upsert({ key: "thumb_log", value: [{ at: new Date().toISOString(), ...entry }, ...list].slice(0, 20) });
  } catch { /* kayıt tutulamazsa render sürsün */ }
}

async function renderLong(job, dir) {
  const { data: script } = await sb.from("scripts").select("*").eq("id", job.script_id).single();
  const { data: takes } = await sb.from("voice_takes").select("*").eq("script_id", script.id);
  const plan = script.visual_plan || [];
  const parts = [
    ...(script.hook ? [{ idx: -1, heading: script.title, text: script.hook }] : []),
    ...script.sections.map((s, i) => ({ idx: i, heading: s.heading, text: s.text })),
  ];
  const segments = [];
  for (const p of parts) {
    const take = takes.find((t) => t.section_index === p.idx);
    if (!take) throw new Error(`bölüm ${p.idx} için ses yok`);
    const vp = plan.find((x) => x.index === p.idx) || {};
    segments.push({
      ...p,
      audioFile: await download(take.audio_path, path.join(dir, `in-${p.idx}${path.extname(take.audio_path)}`)),
      queries: vp.queries?.length ? vp.queries : ["cinematic landscape"],
      entities: vp.entities || [],
      onScreen: vp.on_screen_text || "",
      mood: vp.mood || "calm",
    });
  }
  await asrCleanSegments(segments, dir, script.pronunciations);
  imageCredits = []; thumbPhotos = [];
  const { data: ch } = await sb.from("channels").select("slug").eq("id", script.channel_id).maybeSingle();
  const result = await renderVideo(segments, { vertical: false, dir, thumbText: script.seo?.thumbnail_text,
    thumbStyle: STYLE_BY_SLUG[ch?.slug] || "ekran", thumbTag: script.seo?.thumbnail_tag, thumbHighlight: script.seo?.thumbnail_highlight });
  // Bölümleri GERÇEK ses sürelerinden yaz (SEO ajanı seslendirmeden önce tahminle yazmıştı) + görsel atıfları
  try {
    const chapters = realChapters(segments, result.total);
    const patch = { ...(script.seo || {}), image_credits: imageCredits };
    if (chapters.length) patch.chapters = chapters;
    {
      const { error } = await sb.from("scripts").update({ seo: patch }).eq("id", script.id);
      if (error) log(`bölümler kaydedilemedi: ${error.message}`); else log(`bölümler: ${chapters.length} adet`);
    }
  } catch (e) { log(`bölüm hesabı atlandı: ${e.message}`); } // best-effort: video yine de teslim edilir
  return result;
}

/** YouTube kuralları: ilk 00:00, en az 3 bölüm, her biri ≥10 sn; kısa bölüm öncekine katılır. */
function realChapters(segments, total) {
  const mmss = (t) => { t = Math.round(t); const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), x = t % 60;
    return h ? `${h}:${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}` : `${String(m).padStart(2, "0")}:${String(x).padStart(2, "0")}`; };
  let t = 0;
  const raw = segments.map((s) => { const c = { sec: t, label: s.idx === -1 ? "Giriş" : String(s.heading || "").trim() }; t += s.dur; return c; });
  const out = [];
  for (const c of raw) {
    if (!c.label) continue;
    if (!out.length) { out.push({ ...c, sec: 0 }); continue; }
    if (c.sec - out[out.length - 1].sec < 10) continue;
    out.push(c);
  }
  if (out.length && total - out[out.length - 1].sec < 10) out.pop();
  return out.length >= 3 ? out.map((c) => ({ time: mmss(c.sec), label: c.label.slice(0, 60) })) : [];
}

async function renderShort(job, dir) {
  const { data: short } = await sb.from("shorts").select("*").eq("id", job.short_id).single();
  // v2: bağımsız shortların senaryosu yoktur (script_id null) — görsel ipuçları short'un kendisinden gelir
  const { data: script } = short.script_id
    ? await sb.from("scripts").select("visual_plan, seo, pronunciations").eq("id", short.script_id).single()
    : { data: null };
  const fallback = (script?.visual_plan || []).flatMap((v) => v.queries).slice(0, 4);
  const ownEntities = Array.isArray(short.entities) ? short.entities : [];
  const segments = [{
    idx: 0, heading: short.title, text: short.text,
    audioFile: await download(short.audio_path, path.join(dir, `in-short${path.extname(short.audio_path)}`)),
    queries: short.broll_queries?.length ? short.broll_queries : fallback,
    entities: [...new Set([...ownEntities, ...(script?.visual_plan || []).flatMap((v) => v.entities || [])])].slice(0, 4),
    onScreen: short.on_screen_text || "", mood: short.mood || "energetic",
  }];
  await asrCleanSegments(segments, dir, script?.pronunciations);
  imageCredits = []; thumbPhotos = [];
  const result = await renderVideo(segments, { vertical: true, dir, thumbText: short.seo?.thumbnail_text });
  if (imageCredits.length) {
    const { error } = await sb.from("shorts").update({ seo: { ...(short.seo || {}), image_credits: imageCredits } }).eq("id", short.id);
    if (error) log(`görsel atıfları kaydedilemedi: ${error.message}`); // best-effort
  }
  return result;
}

/* ───────────── seslendirme (kendi sesinden klon, Chatterbox) ───────────── */

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PY = process.env.PYTHON || "python3";

/** Ses profilindeki örneklerden temiz bir referans dosyası hazırlar (sessizlik kırpılmış, ~20 sn). */
async function buildReference(dir) {
  const { data } = await sb.from("app_settings").select("value").eq("key", "voice_profile").maybeSingle();
  const paths = data?.value?.ref_paths || [];
  if (!paths.length) throw new Error("Ses profili yok — Ayarlar → Ses profili bölümünden kayıt yapın");
  const inputs = [];
  for (const [i, p] of paths.entries()) inputs.push(await download(p, path.join(dir, `ref-in-${i}${path.extname(p) || ".webm"}`)));
  const ref = path.join(dir, "ref.wav");
  const args = [];
  inputs.forEach((f) => args.push("-i", f));
  await ffmpeg([...args,
    "-filter_complex", `${inputs.map((_, i) => `[${i}:a]`).join("")}concat=n=${inputs.length}:v=0:a=1,` +
      // Oda uğultusu/hışırtı referansa girerse model onu da kopyalar: önce gürültü temizle,
      // sonra konuşma aralarındaki boşlukları at (eşik temizlenmiş sese göre)
      "highpass=f=80,lowpass=f=11000,afftdn=nr=14:nf=-42:tn=1," +
      "silenceremove=start_periods=1:start_threshold=-40dB:stop_periods=-1:stop_duration=0.4:stop_threshold=-40dB," +
      "loudnorm=I=-18:TP=-2,atrim=0:20",
    "-ac", "1", "-ar", "24000", ref]);
  return ref;
}

function cleanForSpeech(t) {
  return String(t || "")
    .replace(/[\[\]{}<>*_#|~^]/g, " ")
    .replace(/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Hazır ses kayıtlarını render öncesi Whisper'la temizler (eski seslendirmelerdeki son/ara mırıltı).
 * Yalnızca Kaggle'da (dizüstü bu yükte kapanıyordu). Başarısız olursa özgün sesle devam edilir.
 */
async function asrCleanSegments(segments, dir, lex) {
  if (!ON_KAGGLE && process.env.ASR_CLEAN !== "1") return;
  const jobsFile = path.join(dir, "clean-jobs.json");
  const outDir = path.join(dir, "clean-out");
  const jobs = segments.map((sg, k) => ({ id: `c${k}`, audio: sg.audioFile, text: sg.text || "", lex: lex || {} }))
    .filter((j) => j.text.trim());
  if (!jobs.length) return;
  await writeFile(jobsFile, JSON.stringify(jobs));
  const ok = await new Promise((resolve) => {
    const p = spawn(PY, [path.join(HERE, "tts.py"), "--clean", "--jobs", jobsFile, "--out", outDir],
      { stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PYTHONIOENCODING: "utf-8", TQDM_DISABLE: "1",
        OMP_NUM_THREADS: THREADS, MKL_NUM_THREADS: THREADS } });
    let err = "";
    p.stdout.on("data", (d) => String(d).split(/\r|\n/).filter((l) => l.startsWith("[clean]")).forEach((l) => log(l)));
    p.stderr.on("data", (d) => { err = (err + String(d)).slice(-3000); });
    p.on("close", (code) => { if (code !== 0) log(`ses temizleme atlandı: ${err.split("\n").slice(-3).join(" ")}`); resolve(code === 0); });
    p.on("error", () => resolve(false));
  });
  if (!ok) return;
  for (const j of jobs) {
    const f = path.join(outDir, `${j.id}.wav`);
    try { await stat(f); segments[Number(j.id.slice(1))].audioFile = f; } catch { /* bu parça temizlenemedi */ }
  }
}

async function runTts(ref, items, dir) {
  const jobsFile = path.join(dir, "tts-jobs.json");
  const outDir = path.join(dir, "tts-out");
  await writeFile(jobsFile, JSON.stringify(items));
  await new Promise((resolve, reject) => {
    const p = spawn(PY, [path.join(HERE, "tts.py"), "--ref", ref, "--jobs", jobsFile, "--out", outDir, "--lang", "tr"],
      { stdio: ["ignore", "pipe", "pipe"],
        env: { ...process.env, TQDM_DISABLE: "1", HF_HUB_DISABLE_PROGRESS_BARS: "1", PYTHONIOENCODING: "utf-8",
          // torch.set_num_threads tek başına yetmiyor: OpenMP/MKL/OpenBLAS/numba kendi havuzlarını açıyordu (%100 CPU)
          TTS_THREADS: THREADS, OMP_NUM_THREADS: THREADS, MKL_NUM_THREADS: THREADS, OPENBLAS_NUM_THREADS: THREADS,
          NUMEXPR_NUM_THREADS: THREADS, NUMBA_NUM_THREADS: THREADS, VECLIB_MAXIMUM_THREADS: THREADS } });
    let err = "";
    // İlerleme satırlarını panele/DB'ye yaz: tüm bölümler tek seferde üretildiği için aksi halde saatlerce iz yok
    p.stdout.on("data", (d) => {
      for (const line of String(d).split(/\r|\n/)) {
        const l = line.trim();
        if (!l) continue;
        log(l);
        if (l.startsWith("[tts]")) {
          // best-effort: ilerleme kaydı başarısız olsa da seslendirme sürer
          sb.from("app_settings").upsert({ key: "tts_progress", value: { at: new Date().toISOString(), total: items.length, line: l.slice(0, 200) } })
            .then(({ error }) => { if (error) log(`ilerleme yazılamadı: ${error.message}`); });
        }
      }
    });
    p.stderr.on("data", (d) => {
      const text = String(d);
      err = (err + text).slice(-8000);   // sadece son kısmı tut (bellek şişmesin)
      // ilerleme çubuğu/uyarı gürültüsünü konsola basma; yalnızca kendi satırlarımız ve hatalar
      for (const line of text.split(/\r|\n/)) {
        if (/^\[tts\]|Traceback|Error|error:/.test(line.trim())) log(line.trim());
      }
    });
    p.on("close", (code) => (code === 0 ? resolve() : reject(new Error(`tts.py ${code}: ${err.slice(-800)}`))));
  });
  return outDir;
}

async function toMp3(wav, mp3) {
  // Tok ve dolgun anlatıcı sesi: alt frekans gövdesi, hafif varlık (presence), ölçülü sıkıştırma
  const voiceTone = "highpass=f=60,bass=g=3.5:f=120:w=0.7,equalizer=f=320:t=q:w=1.4:g=-1.5," +
    "equalizer=f=3200:t=q:w=1.2:g=2,acompressor=threshold=-21dB:ratio=2.8:attack=6:release=140:makeup=2.5";
  await ffmpeg(["-i", wav, "-af", `${voiceTone},loudnorm=I=-16:TP=-1.5`, "-ac", "1", "-ar", "44100", "-b:a", "128k", mp3]);
  return mp3;
}

/** voice işi: script_id → eksik tüm bölümler + o senaryonun shorts'ları; ikisi de yoksa test örneği. */
async function processVoice(job, dir) {
  const ref = await buildReference(dir);
  const items = [];
  let script = null, shorts = [];

  if (job.script_id) {
    ({ data: script } = await sb.from("scripts").select("*").eq("id", job.script_id).single());
    const { data: takes } = await sb.from("voice_takes").select("section_index").eq("script_id", script.id);
    const have = new Set((takes || []).map((t) => t.section_index));
    if (script.hook && !have.has(-1)) items.push({ id: "sec_-1", text: cleanForSpeech(script.hook) });
    script.sections.forEach((s, i) => { if (!have.has(i)) items.push({ id: `sec_${i}`, text: cleanForSpeech(s.text) }); });
    ({ data: shorts } = await sb.from("shorts").select("id, text, audio_path").eq("script_id", script.id));
    for (const sh of shorts || []) if (!sh.audio_path) items.push({ id: `short_${sh.id}`, text: cleanForSpeech(sh.text) });
  } else if (job.short_id) {
    const { data: sh } = await sb.from("shorts").select("id, text, script_id").eq("id", job.short_id).single();
    items.push({ id: `short_${sh.id}`, text: cleanForSpeech(sh.text) });
    if (sh.script_id) ({ data: script } = await sb.from("scripts").select("pronunciations").eq("id", sh.script_id).single());
  } else {
    items.push({ id: "test", text: "Merhaba, bu benim sesimle üretilmiş bir deneme kaydı. Bugün sizlere çok ilginç bir konuyu anlatacağım, hazırsanız başlayalım." });
  }

  if (!items.length) { log("seslendirilecek bir şey yok"); return { total: 0 }; }
  log(`${items.length} parça seslendirilecek`);
  // Okunuş sözlüğü: panelden genel ayar (app_settings.pronunciations) + senaryoya özel (Okunuş ajanı)
  const { data: lexRow } = await sb.from("app_settings").select("value").eq("key", "pronunciations").maybeSingle();
  // Sayı içeren ya da noktalı kısaltmalar (M.Ö., "PHerc. 1667") sayı/kısaltma normalleştiricisine kalsın: model "me ö" gibi bozuk okunuş verebiliyor
  const fromScript = Object.fromEntries(Object.entries(script?.pronunciations || {})
    .filter(([k, v]) => !/\d|\./.test(k) && String(v).trim() && String(v).toLocaleLowerCase("tr") !== k.toLocaleLowerCase("tr")));
  const lex = { ...(lexRow?.value && typeof lexRow.value === "object" ? lexRow.value : {}), ...fromScript };
  for (const it of items) it.lex = lex;
  if (Object.keys(lex).length) log(`okunuş sözlüğü: ${Object.keys(lex).length} ifade`);
  const outDir = await runTts(ref, items, dir);

  let total = 0;
  for (const it of items) {
    const mp3 = await toMp3(path.join(outDir, `${it.id}.wav`), path.join(dir, `${it.id}.mp3`));
    const dur = await duration(mp3);
    total += dur;
    if (it.id === "test") {
      const p = await upload(`voice-samples/test-${Date.now()}.mp3`, mp3, "audio/mpeg");
      const { data } = await sb.from("app_settings").select("value").eq("key", "voice_profile").single();
      await sb.from("app_settings").update({ value: { ...data.value, test_path: p, tested_at: new Date().toISOString() } }).eq("key", "voice_profile");
    } else if (it.id.startsWith("sec_")) {
      const idx = Number(it.id.slice(4));
      const p = await upload(`takes/${script.id}/${idx}-clone-${Date.now()}.mp3`, mp3, "audio/mpeg");
      await sb.from("voice_takes").upsert(
        { script_id: script.id, section_index: idx, audio_path: p, source: "clone", duration_sec: Math.round(dur * 100) / 100 },
        { onConflict: "script_id,section_index" });
    } else {
      const shortId = it.id.slice(6);
      const p = await upload(`shorts/${shortId}/voice-clone-${Date.now()}.mp3`, mp3, "audio/mpeg");
      await sb.from("shorts").update({ audio_path: p, audio_source: "clone", duration_sec: Math.round(dur) }).eq("id", shortId);
    }
  }
  return { total };
}

async function processJob(job) {
  const dir = await mkdtemp(path.join(tmpdir(), "render-"));
  log(`iş ${job.id} (${job.kind}) başladı, deneme ${job.attempts}`);
  try {
    if (job.kind === "voice") {
      const { total } = await processVoice(job, dir);
      await sb.from("render_jobs").update({ status: "done", duration_sec: Math.round(total * 100) / 100, error: null }).eq("id", job.id);
      log(`seslendirme ${job.id} tamam (${total.toFixed(0)} sn ses)`);
      return;
    }
    const { final, thumb, total } = job.kind === "long" ? await renderLong(job, dir) : await renderShort(job, dir);
    const base = `renders/${job.id}`;
    await upload(`${base}/video.mp4`, final, "video/mp4");
    await upload(`${base}/thumb.jpg`, thumb, "image/jpeg");
    await sb.from("render_jobs").update({
      status: "done", video_path: `${base}/video.mp4`, thumbnail_path: `${base}/thumb.jpg`,
      duration_sec: Math.round(total * 100) / 100, error: null,
    }).eq("id", job.id);
    log(`iş ${job.id} tamam`);
  } catch (e) {
    log(`iş ${job.id} HATA`, e.message);
    await sb.from("render_jobs").update({
      status: job.attempts < 3 ? "queued" : "failed", error: e.message.slice(0, 4000),
    }).eq("id", job.id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ───────────── YouTube yükleme ───────────── */

async function accessToken(refresh_token) {
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token, grant_type: "refresh_token",
    }),
  });
  const j = await r.json();
  if (!j.access_token) throw new Error(`token yenilenemedi: ${JSON.stringify(j).slice(0, 200)}`);
  return j.access_token;
}

async function publishItem(item) {
  const dir = await mkdtemp(path.join(tmpdir(), "pub-"));
  try {
    const { data: acc } = await sb.from("youtube_accounts").select("*").eq("channel_id", item.channel_id).maybeSingle();
    if (!acc) throw new Error("Bu kanal için YouTube bağlı değil (Ayarlar → YouTube bağla)");
    const { data: job } = await sb.from("render_jobs").select("*").eq("id", item.render_job_id).single();
    const { data: channel } = await sb.from("channels").select("settings").eq("id", item.channel_id).single();

    // YouTube politikası: kişinin KENDİ sesini klonlayıp seslendirme yapması beyan gerektirmez
    // (support.google.com/youtube/answer/14328491). Ses profili kanal sahibinin kendi kaydı olduğundan false.
    // Kanal ayarında synthetic_disclosure=true ise yine de beyan edilir.
    const synthetic = channel?.settings?.synthetic_disclosure === true;

    const token = await accessToken(acc.refresh_token);
    const video = await download(job.video_path, path.join(dir, "v.mp4"));
    const size = (await stat(video)).size;
    const future = item.scheduled_at && new Date(item.scheduled_at) > new Date();

    const meta = {
      snippet: {
        title: item.title, description: item.description, tags: item.tags,
        categoryId: String(channel?.settings?.youtube_category_id || "22"),
        defaultLanguage: "tr", defaultAudioLanguage: "tr",
      },
      status: {
        privacyStatus: future ? "private" : item.privacy,
        ...(future ? { publishAt: new Date(item.scheduled_at).toISOString() } : {}),
        selfDeclaredMadeForKids: false,
        containsSyntheticMedia: synthetic,
      },
    };

    const init = await fetch(
      "https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status",
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`, "Content-Type": "application/json; charset=UTF-8",
          "X-Upload-Content-Type": "video/mp4", "X-Upload-Content-Length": String(size),
        },
        body: JSON.stringify(meta),
      }
    );
    if (!init.ok) throw new Error(`YouTube init ${init.status}: ${(await init.text()).slice(0, 400)}`);
    const put = await fetch(init.headers.get("location"), {
      method: "PUT",
      headers: { "Content-Type": "video/mp4", "Content-Length": String(size) },
      body: await readFile(video),
    });
    const res = await put.json();
    if (!put.ok || !res.id) throw new Error(`YouTube yükleme ${put.status}: ${JSON.stringify(res).slice(0, 400)}`);
    log(`YouTube yüklendi: ${res.id}`);

    if (job.thumbnail_path && item.platform === "youtube") {
      const thumb = await download(job.thumbnail_path, path.join(dir, "t.jpg"));
      const tr = await fetch(`https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${res.id}`, {
        method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "image/jpeg" },
        body: await readFile(thumb),
      });
      if (!tr.ok) log("kapak yüklenemedi (kanal doğrulaması gerekebilir):", tr.status);
    }

    await sb.from("publish_queue").update({ status: "published", youtube_video_id: res.id, error: null }).eq("id", item.id);
    if (item.topic_id && !item.short_id) await sb.from("topics").update({ status: "published" }).eq("id", item.topic_id);
  } catch (e) {
    log(`yayın ${item.id} HATA`, e.message);
    await sb.from("publish_queue").update({ status: "failed", error: e.message.slice(0, 4000) }).eq("id", item.id);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/* ───────────── ana döngü ───────────── */

// Sürekli modda süre bütçesi her turda yeniden başlar (eskiden süreç başlangıcından sayılıyordu:
// 150 dk sonra worker hiç iş almıyordu). Kod güncellendiyse iş arasında durulur.
let codeChanged = () => false;
let lastWorkAt = Date.now();
/* ═════════════ v3: sessiz kanallar (ambiyans + yazılı shorts) ═════════════
 * productions tablosu. Seslendirme yok: ses soundscape.py ile kodla üretilir ya da Freesound CC0 kayıtlarından karışır.
 * Uzun videolar saatlerce sürer; dosya Supabase'e konmaz, doğrudan YouTube'a parça parça yüklenir. */

const FREESOUND = process.env.FREESOUND_API_KEY;

/** Freesound'da CC0 kayıt arar, en uygun önizlemeyi (HQ mp3) indirir. Anahtar yoksa null. */
async function freesoundFile(query, dir, minDur = 30) {
  if (!FREESOUND) return null;
  const params = new URLSearchParams({
    query, token: FREESOUND, page_size: "15", sort: "rating_desc",
    filter: `license:"Creative Commons 0" duration:[${minDur} TO 1200]`,
    fields: "id,name,duration,previews,avg_rating,num_downloads",
  });
  const r = await fetch(`https://freesound.org/apiv2/search/text/?${params}`);
  if (!r.ok) { log("freesound arama", r.status, query); return null; }
  const res = (await r.json()).results || [];
  const pick = res.sort((a, b) => (b.avg_rating || 0) * Math.log10(10 + (b.num_downloads || 0))
    - (a.avg_rating || 0) * Math.log10(10 + (a.num_downloads || 0)))[0];
  if (!pick) return null;
  const dest = path.join(dir, `fs-${pick.id}.mp3`);
  await fetchFile(pick.previews["preview-hq-mp3"], dest);
  return { file: dest, credit: `"${pick.name}" (freesound.org/s/${pick.id}, CC0)` };
}

/** Plan katmanlarından ses yatağı (WAV). freesound katmanları indirilip "file" katmanına çevrilir. */
async function buildBed(audio, seconds, dir, seed) {
  const layers = [];
  const credits = [];
  for (const l of audio?.layers || []) {
    if (l.type === "freesound") {
      const f = await freesoundFile(l.query, dir).catch((e) => { log("freesound", e.message); return null; });
      if (f) { layers.push({ type: "file", path: f.file, level: l.level ?? 0.6 }); credits.push(f.credit); }
      else if (l.fallback) layers.push({ type: l.fallback, level: l.level ?? 0.6 });
    } else layers.push(l);
  }
  if (!layers.length) layers.push({ type: "pink_noise", level: 0.5 });
  const spec = path.join(dir, `spec-${seed}.json`);
  const out = path.join(dir, `bed-${seed}.wav`);
  await writeFile(spec, JSON.stringify({ seed, layers }));
  await run(PY, [path.join(HERE, "soundscape.py"), "--spec", spec, "--out", out, "--seconds", String(Math.ceil(seconds))]);
  return { wav: out, credits };
}

/** Stok klipten dikişsiz döngü parçası: [F..L) bölümü, sonunda [0..F) ile çapraz geçer → başa dönüş görünmez. */
async function loopSegment(clip, { w, h, maxLen = 40, grade = "", dir, name = "seg" }) {
  const dur = await duration(clip);
  const F = 2;
  const L = Math.max(8, Math.min(maxLen, dur - 0.5));
  const out = path.join(dir, `${name}.mp4`);
  const fit = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},fps=24,format=yuv420p${grade ? "," + grade : ""}`;
  const fc = `[0:v]${fit},split=2[a][b];[a]trim=${F}:${L},setpts=PTS-STARTPTS[main];[b]trim=0:${F},setpts=PTS-STARTPTS[head];` +
    `[main][head]xfade=transition=fade:duration=${F}:offset=${(L - 2 * F).toFixed(2)}[v]`;
  await ffmpeg(["-i", clip, "-filter_complex", fc, "-map", "[v]", "-an", "-c:v", "libx264", "-preset", "slow", "-crf", "28",
    // Kesit bir kez kodlanıp saatlerce tekrarlanır: yavaş ön ayar ucuz, bit hızı tavanı Drive'da yer kazandırır (~1 GB/saat altı)
    "-maxrate", "2200k", "-bufsize", "4400k", "-g", "48", "-pix_fmt", "yuv420p", out], dir);
  return out;
}

const GRADE = {
  cozy: "eq=saturation=0.9:gamma=0.95,colorbalance=rs=0.06:gs=0.02:bs=-0.05,vignette=PI/5",
  night: "eq=brightness=-0.06:saturation=0.85,colorbalance=bs=0.06,vignette=PI/4",
  fresh: "eq=saturation=1.08:contrast=1.03",
  calm: "eq=saturation=0.95,vignette=PI/6",
};

function escDraw(t) {
  return String(t).replace(/\\/g, "\\\\").replace(/:/g, "\\:").replace(/'/g, "\u2019").replace(/%/g, "\\%");
}

/** Kapak: döngü parçasından kare + büyük başlık + süre rozeti */
async function ambientThumb(seg, { text, badge, dir }) {
  const out = path.join(dir, "thumb.jpg");
  const lines = String(text || "").toUpperCase().split(/\n|\|/).map((x) => x.trim()).filter(Boolean).slice(0, 2);
  const draws = lines.map((l, i) =>
    `drawtext=${DRAWFONT}:text='${escDraw(l)}':fontcolor=white:fontsize=${i === 0 ? 96 : 76}:borderw=5:bordercolor=black@0.7:` +
    `x=(w-text_w)/2:y=h*0.62+${i * 110}`);
  if (badge) draws.push(`drawbox=x=w-360:y=40:w=320:h=110:color=black@0.55:t=fill,drawtext=${DRAWFONT}:text='${escDraw(badge)}':` +
    `fontcolor=white:fontsize=72:x=w-200-text_w/2:y=58`);
  await ffmpeg(["-ss", "3", "-i", seg, "-frames:v", "1", "-vf", ["scale=1280:720", "eq=brightness=0.03:contrast=1.08", ...draws].join(","), "-q:v", "3", out], dir);
  return out;
}

async function encodeAac(wav, out, dir, { start = 0, len = null, fade = 0 } = {}) {
  const af = fade ? [`afade=t=in:d=${fade}`, len ? `afade=t=out:st=${Math.max(0, len - fade)}:d=${fade}` : null].filter(Boolean).join(",") : null;
  await ffmpeg(["-ss", String(start), ...(len ? ["-t", String(len)] : []), "-i", wav, ...(af ? ["-af", af] : []),
    "-c:a", "aac", "-b:a", "160k", out], dir);
  return out;
}

// Telefonlarda ve YouTube uygulamasında sorunsuz açılan dikey MP4: H.264 High@4.1, yuv420p, kare piksel, 30 fps,
// AAC 48 kHz stereo, moov başta (faststart) — aksi halde YouTube "önizleme yapılamıyor" diyebiliyor
const MOBILE_MP4 = ["-c:v", "libx264", "-profile:v", "high", "-level:v", "4.1", "-pix_fmt", "yuv420p", "-r", "30",
  "-c:a", "aac", "-b:a", "160k", "-ar", "48000", "-ac", "2", "-movflags", "+faststart", "-brand", "mp42"];

/** Uzun ambiyans videosu + türeyen shortlar */
async function renderAmbient(prod, dir) {
  const plan = prod.plan || {};
  const hours = Math.max(0.5, Math.min(Number(plan.hours) || 3, 10));
  const total = Math.round(hours * 3600);
  const clips = await stockClips(plan.visual_queries || ["rain window cozy"], "landscape", 1, dir);
  if (!clips.length) throw new Error("uygun stok görüntü bulunamadı");
  const seg = await loopSegment(clips[0].file, { w: 1920, h: 1080, grade: GRADE[plan.grade] || GRADE.calm, dir });
  const bedSec = 900;
  const { wav, credits } = await buildBed(plan.audio, bedSec, dir, Number(plan.seed) || Math.floor(Math.random() * 1e6));
  const bedAac = await encodeAac(wav, path.join(dir, "bed.m4a"), dir);
  const final = path.join(dir, "ambient.mp4");
  log(`ambiyans: ${hours} saat birleştiriliyor`);
  await ffmpeg(["-stream_loop", "-1", "-i", seg, "-stream_loop", "-1", "-i", bedAac, "-map", "0:v", "-map", "1:a",
    "-c", "copy", "-t", String(total), final], dir);
  const thumb = await ambientThumb(seg, { text: plan.thumb_text || prod.title, badge: `${hours % 1 ? hours.toFixed(1) : hours} HOURS`, dir });

  // türeyen dikey shortlar (aynı sahne ve ses)
  const shorts = [];
  for (const [i, sp] of (plan.shorts || []).slice(0, 3).entries()) {
    const len = Math.max(12, Math.min(Number(sp.seconds) || 20, 45));
    const v = path.join(dir, `short-${i}.mp4`);
    const a = await encodeAac(wav, path.join(dir, `short-${i}.m4a`), dir, { start: 60 * (i + 1), len, fade: 1.5 });
    const cap = String(sp.caption || "").slice(0, 60);
    const vf = ["scale=1080:1920:force_original_aspect_ratio=increase", "crop=1080:1920", "setsar=1", ...(cap ? [`drawtext=${DRAWFONT}:text='${escDraw(cap)}':fontcolor=white:fontsize=64:` +
      `borderw=4:bordercolor=black@0.6:x=(w-text_w)/2:y=h*0.16`] : [])].join(",");
    await ffmpeg(["-stream_loop", "-1", "-i", seg, "-i", a, "-map", "0:v", "-map", "1:a", "-vf", vf, "-t", String(len),
      "-preset", "veryfast", "-crf", "22", ...MOBILE_MP4, "-shortest", v], dir);
    shorts.push({ file: v, len, spec: sp });
  }
  return { final, thumb, total, credits, shorts };
}

/** ASS: satırlar sırayla belirir ve ekranda kalır (blok dikey ortalı) */
// Yazılı short: satırlar TEK TEK, ekranın ortasında belirip solarak gider; sonraki gelir. Son satır sona kadar kalır.
// Satır içinde *kelime* altın renkle vurgulanır; "— Yazar" satırı küçük ve italik.
const TEXT_FONT = "Crimson Text";
const FONT_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "fonts");

// Düzenler: her short farklı görünsün (seri üretim izi bırakmasın)
const TEXT_LAYOUTS = {
  center: { y: 930, style: "T" },
  card:   { y: 900, style: "K" },     // yarı saydam koyu kart üstünde
  upper:  { y: 640, style: "T" },
  lower:  { y: 1180, style: "T" },
};
function textAss(lines, spans, total, { accent = "&H0050B4E6", layout = "center", font = TEXT_FONT } = {}) {
  const L = TEXT_LAYOUTS[layout] || TEXT_LAYOUTS.center;
  const wrap = (t, n) => {
    const out = []; let cur = "";
    for (const w of String(t).split(/\s+/)) {
      if ((cur + " " + w).replace(/\*/g, "").trim().length > n && cur) { out.push(cur); cur = w; } else cur = (cur + " " + w).trim();
    }
    if (cur) out.push(cur);
    return out;
  };
  const clean = (x) => x.replace(/[{}\\]/g, "");
  const ev = [];
  lines.forEach((line, i) => {
    const author = /^[—–-]\s*\S/.test(line.trim());
    const words = line.replace(/\*/g, "").split(/\s+/).length;
    const size = author ? 64 : words <= 5 ? 120 : words <= 9 ? 104 : 92;
    const body = wrap(line, size >= 120 ? 16 : size >= 104 ? 20 : 23).map(clean).join("\\N")
      // *vurgu* → altın renk (satır kırılsa da çalışır)
      .replace(/\*([^*]+)\*/g, `{\\c${accent}}$1{\\c&H00F4F1EC&}`).replace(/\*/g, "");
    const [st, en] = spans[i];
    const last = i === lines.length - 1;
    const end = last ? total : en;
    const fadeOut = last ? 600 : 450;
    ev.push(`Dialogue: 0,${assTime(st)},${assTime(end)},${L.style},,0,0,0,,{\\an5\\pos(540,${L.y})\\fs${size}${author ? "\\i1\\c&H00B4C8D2&" : ""}\\fad(450,${fadeOut})\\t(0,${Math.round((end - st) * 1000)},\\fscx103\\fscy103)}${body}`);
  });
  return `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 2

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: T,${font},96,&H00F4F1EC,&H000000FF,&H00000000,&H64000000,-1,0,0,0,100,100,0.5,0,1,0,3,5,90,90,0,1
Style: K,${font},96,&H00F4F1EC,&H000000FF,&H8C101418,&H00000000,-1,0,0,0,100,100,0.5,0,3,26,0,5,90,90,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${ev.join("\n")}
`;
}


/** Yazılı short: karartılmış dikey arka plan + sırayla beliren satırlar + sessiz müzik/doğa yatağı */
async function renderTextShort(prod, dir) {
  const plan = prod.plan || {};
  const lines = (plan.lines || []).map((l) => String(l).trim()).filter(Boolean).slice(0, 7);
  if (!lines.length) throw new Error("yazı satırı yok");
  // Her satır okunacak kadar ekranda kalır: 1.4 sn + kelime başına ~0.33 sn; satırlar üst üste binmez
  const spans = [];
  let t = 0.3;
  for (const l of lines) {
    const dur = 1.4 + l.replace(/\*/g, "").split(/\s+/).length / 3.0;
    spans.push([t, t + dur]);
    t += dur + 0.12;   // çakışma yok: önceki tamamen solunca sıradaki belirir
  }
  const total = Math.max(6, Math.min(t + Number(plan.hold ?? 1.8), 30));
  // Arka plan HER ZAMAN video: önce ajanın sorguları, sonra genel sakin sahneler, en son yatay klip (dikeye kırpılır)
  const BG_FALLBACK = ["night city rain window", "ocean waves aerial", "foggy forest road", "clouds timelapse sky", "candle flame dark", "snow falling night"];
  let bg = null;
  for (const [qs, orient] of [[plan.bg_queries || [], "portrait"], [BG_FALLBACK, "portrait"], [BG_FALLBACK, "landscape"]]) {
    for (const q of qs) {
      const clips = await stockClips([q], orient, 1, dir).catch(() => []);
      if (clips[0]?.file) { bg = clips[0].file; break; }
    }
    if (bg) break;
  }
  if (!bg) throw new Error("arka plan videosu bulunamadı (stok servisi yanıt vermedi), tekrar denenecek");
  const assFile = path.join(dir, "t.ass");
  // Görünüm çeşitliliği: düzen, vurgu rengi, yazı tipi, hız tohumdan seçilir
  const seedN = [...String(prod.id || "")].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7);
  const pick = (arr, k) => arr[(seedN >>> k) % arr.length];
  const layout = plan.layout || pick(["center", "card", "upper", "lower", "center"], 1);
  const accent = pick(["&H0050B4E6", "&H0066D9FF", "&H00B48CFF", "&H0080E0A0"], 5);
  const font = pick(["Crimson Text", "Crimson Text", "Anton"], 9);
  await writeFile(assFile, textAss(lines, spans, total, { layout, accent, font }));
  // Yazı tipi işin klasörüne kopyalanır: ffmpeg cwd=dir ile çalışır, fontsdir göreli verilir
  await run("cp", ["-r", FONT_DIR, path.join(dir, "fonts")]).catch(() => {});
  const { wav } = await buildBed(plan.audio || { layers: [{ type: "pad", level: 0.6, mood: "calm" }] }, total + 2, dir, Number(plan.seed) || 1);
  const a = await encodeAac(wav, path.join(dir, "a.m4a"), dir, { len: total, fade: 1 });
  const out = path.join(dir, "text.mp4");
  const look = "eq=brightness=-0.22:saturation=0.8,boxblur=3:1";
  const handle = String(prod._handle || "").replace(/[^@\w.]/g, "");
  const mark = handle ? `,drawtext=${DRAWFONT}:text='${handle}':fontsize=34:fontcolor=white@0.55:x=(w-tw)/2:y=h-170` : "";
  await ffmpeg(["-stream_loop", "-1", "-i", bg, "-i", a, "-map", "0:v", "-map", "1:a", "-vf",
    `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,setsar=1,${look},ass=${B(assFile)}:fontsdir=fonts${mark}`,
    "-t", total.toFixed(2), "-preset", "veryfast", "-crf", "21", ...MOBILE_MP4, out], dir);
  const thumb = path.join(dir, "thumb.jpg");
  await ffmpeg(["-ss", String(Math.max(0, total - 1)), "-i", out, "-frames:v", "1", "-q:v", "3", thumb], dir);
  return { final: out, thumb, total };
}



/* ───────────── Kuran shortu: Kur'an görseli + hafız tilaveti + Arapça ayet ve Diyanet meali (cümle cümle solarak) ───────────── */
// Duraklar (vakf işaretleri) Arapça ayeti cümlelere böler; meal de aynı sayıda parçaya bölünür
const WAQF = /\s*[ۖۗۚۛۙۘ]\s*/u;

function splitVerse(ar, tr, maxParts = 4) {
  let a = ar.split(WAQF).map((x) => x.trim()).filter(Boolean);
  // çok kısa parçaları komşusuyla birleştir, en fazla maxParts
  const merged = [];
  for (const x of a) {
    if (merged.length && (merged[merged.length - 1].length < 28 || x.length < 18)) merged[merged.length - 1] += " " + x;
    else merged.push(x);
  }
  a = merged;
  while (a.length > maxParts) {
    let k = 0, best = Infinity;
    for (let i = 0; i < a.length - 1; i++) { const l = a[i].length + a[i + 1].length; if (l < best) { best = l; k = i; } }
    a.splice(k, 2, a[k] + " " + a[k + 1]);
  }
  if (a.length === 1) return [{ ar, tr, w: 1 }];
  // meali cümlelere böl, Arapça parça uzunluklarına orantılı grupla
  const sent = tr.split(/(?<=[.;:!?])\s+/).filter(Boolean);
  const total = a.reduce((n, x) => n + x.length, 0);
  const trParts = [];
  if (sent.length >= a.length) {
    let si = 0;
    const trTotal = sent.reduce((n, x) => n + x.length, 0);
    let acc = 0;
    for (let i = 0; i < a.length; i++) {
      const goal = (a.slice(0, i + 1).reduce((n, x) => n + x.length, 0) / total) * trTotal;
      const group = [];
      while (si < sent.length && (acc < goal || group.length === 0) && sent.length - si > a.length - i - 1) { group.push(sent[si]); acc += sent[si].length; si++; }
      trParts.push(group.join(" "));
    }
    if (si < sent.length) trParts[trParts.length - 1] += " " + sent.slice(si).join(" ");
  } else {
    // meal tek cümleyse tamamını ilk parçadan itibaren göster (anlam bölünmesin)
    return [{ ar, tr, w: 1 }];
  }
  return a.map((x, i) => ({ ar: x, tr: trParts[i] || "", w: x.length / total }));
}

async function renderQuran(prod, dir) {
  const plan = prod.plan || {};
  const verses = plan.verses || [];
  if (!verses.length) throw new Error("ayet yok");
  const folder = String(plan.reciter || "Husary_128kbps").replace(/[^\w.-]/g, "");
  // 1) ayet sesleri (EveryAyah, ayet başına mp3)
  const clips = [];
  for (const [i, v] of verses.entries()) {
    const [su, ay] = v.key.split(":").map(Number);
    const url = `https://everyayah.com/data/${folder}/${String(su).padStart(3, "0")}${String(ay).padStart(3, "0")}.mp3`;
    const f = path.join(dir, `v${i}.mp3`);
    let ok = false;
    for (let k = 0; k < 3 && !ok; k++) { try { await fetchFile(url, f); ok = true; } catch (e) { log("tilavet indirme tekrar", e.message); await sleep(3000); } }
    if (!ok) throw new Error(`tilavet indirilemedi: ${url}`);
    const probed = await run("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]);
    clips.push({ f, dur: Number(String(probed).trim()) || 5 });
  }
  // 2) sesleri art arda (ayet arası 0.45 sn), ses seviyesi eşitlenir
  const GAP = 0.45, LEAD = 0.6;
  const list = path.join(dir, "aud.txt");
  await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `anullsrc=r=48000:cl=stereo`, "-t", String(GAP), path.join(dir, "gap.wav")]);
  await run("ffmpeg", ["-y", "-loglevel", "error", "-f", "lavfi", "-i", `anullsrc=r=48000:cl=stereo`, "-t", String(LEAD), path.join(dir, "lead.wav")]);
  const parts = ["lead.wav"];
  for (const [i, c] of clips.entries()) {
    const w = `v${i}.wav`;
    await run("ffmpeg", ["-y", "-loglevel", "error", "-i", c.f, "-ar", "48000", "-ac", "2", path.join(dir, w)]);
    parts.push(w); if (i < clips.length - 1) parts.push("gap.wav");
  }
  await writeFile(list, parts.map((p) => `file '${p}'`).join("\n"));
  const audio = path.join(dir, "recite.m4a");
  await ffmpeg(["-f", "concat", "-safe", "0", "-i", "aud.txt", "-af", "loudnorm=I=-16:TP=-1.5:LRA=11,aecho=0.8:0.6:40:0.12",
    "-c:a", "aac", "-b:a", "192k", "-ar", "48000", "-ac", "2", "recite.m4a"], dir);
  const total = LEAD + clips.reduce((n, c) => n + c.dur, 0) + GAP * (clips.length - 1) + 1.2;

  // 3) yazılar: her ayet vakf duraklarına göre cümle cümle; süre Arapça uzunluğuna orantılı
  const ev = [];
  let t = LEAD;
  const esc = (x) => String(x).replace(/[{}\\]/g, "");
  for (const [i, v] of verses.entries()) {
    const segs = splitVerse(v.ar, v.tr);
    let st = t;
    for (const sg of segs) {
      const d = clips[i].dur * sg.w;
      const en = st + d + (sg === segs[segs.length - 1] && i < verses.length - 1 ? GAP * 0.6 : 0);
      const arLen = sg.ar.length;
      const arSize = arLen < 40 ? 200 : arLen < 80 ? 175 : arLen < 140 ? 150 : 130;   // Amiri Quran küçük çizer
      const trLen = sg.tr.length;
      const trSize = trLen < 90 ? 64 : trLen < 170 ? 56 : 48;
      ev.push(`Dialogue: 0,${assTime(st)},${assTime(en)},A,,0,0,0,,{\\an2\\pos(540,1000)\\fs${arSize}\\fad(350,350)}${esc(sg.ar)}`);
      ev.push(`Dialogue: 0,${assTime(st + 0.15)},${assTime(en)},M,,0,0,0,,{\\an8\\pos(540,1080)\\fs${trSize}\\fad(400,350)}${esc(sg.tr)}`);
      st = en;
    }
    t += clips[i].dur + GAP;
  }
  const head = `${plan.surah_name || ""} Suresi · ${plan.from}${plan.to > plan.from ? "-" + plan.to : ""}. ayet`;
  ev.push(`Dialogue: 1,${assTime(0)},${assTime(total)},H,,0,0,0,,{\\an8\\pos(540,250)\\fad(600,600)}${esc(head)}`);
  ev.push(`Dialogue: 1,${assTime(0)},${assTime(total)},S,,0,0,0,,{\\an8\\pos(540,320)\\fad(600,600)}${esc(plan.surah_ar || "")}`);
  ev.push(`Dialogue: 1,${assTime(0.5)},${assTime(total)},C,,0,0,0,,{\\an2\\pos(540,1720)\\fad(600,600)}${esc(`Okuyan: ${plan.reciter_name || ""}  ·  Meal: Diyanet`)}`);
  const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: 1080
PlayResY: 1920
WrapStyle: 0

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: A,Amiri Quran,110,&H00E6F6FF,&H000000FF,&H00101010,&H96000000,0,0,0,0,100,100,0,0,1,1,4,2,70,70,0,1
Style: M,Crimson Text,56,&H00F0F4F6,&H000000FF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,0,3,8,100,100,0,1
Style: H,Crimson Text,54,&H0050B4E6,&H000000FF,&H00000000,&H96000000,-1,0,0,0,100,100,1,0,1,0,3,8,60,60,0,1
Style: S,Amiri Quran,120,&H0050B4E6,&H000000FF,&H00000000,&H96000000,0,0,0,0,100,100,0,0,1,0,3,8,60,60,0,1
Style: C,Crimson Text,36,&H00C8D2D8,&H000000FF,&H00000000,&H96000000,0,1,0,0,100,100,0,0,1,0,2,2,60,60,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${ev.join("\n")}
`;
  const assFile = path.join(dir, "q.ass");
  await writeFile(assFile, ass);
  await run("cp", ["-r", FONT_DIR, path.join(dir, "fonts")]).catch(() => {});

  // 4) arka plan: Kur'an / cami görüntüsü (dikey stok video), karartılmış ve hafif yakınlaşan
  const BGQ = ["holy quran", "quran book", "quran reading", "mosque interior", "mosque dome", "prayer beads", "islamic lantern"];
  const seedN = Number(plan.seed) || 1;
  const order = BGQ.map((q, i) => BGQ[(i + seedN) % BGQ.length]);
  let bg = null;
  for (const orient of ["portrait", "landscape"]) {
    for (const q of order) {
      const c = await stockClips([q], orient, 1, dir).catch(() => []);
      if (c[0]?.file) { bg = c[0].file; break; }
    }
    if (bg) break;
  }
  const look = "eq=brightness=-0.28:saturation=0.75,gblur=sigma=2.2,vignette=PI/4";
  const vIn = bg ? ["-stream_loop", "-1", "-i", bg] : ["-f", "lavfi", "-i", "gradients=s=1080x1920:c0=0x0b1f17:c1=0x05100b:speed=0.005"];
  const out = path.join(dir, "quran.mp4");
  await ffmpeg([...vIn, "-i", "recite.m4a", "-map", "0:v", "-map", "1:a", "-vf",
    `scale=1188:2112:force_original_aspect_ratio=increase,crop=1188:2112,zoompan=z='min(1.0+on/3000,1.08)':d=1:x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':s=1080x1920:fps=30,setsar=1,${look},ass=${B(assFile)}:fontsdir=fonts`,
    "-t", total.toFixed(2), "-preset", "veryfast", "-crf", "21", ...MOBILE_MP4, out], dir);
  const thumb = path.join(dir, "thumb.jpg");
  await ffmpeg(["-ss", String(Math.min(total - 0.5, LEAD + 1.5)), "-i", out, "-frames:v", "1", "-q:v", "3", thumb], dir);
  return { final: out, thumb, total };
}

/* ───────────── 3B blok animasyon shortu (Blender bpy, Workbench; CPU'da kare başı ~1 sn) ───────────── */
const BLOCKY_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), "blocky");
const SYS_PY = process.env.SYS_PYTHON || "python3";
let bpyReady = false;
async function ensureBpy() {
  if (bpyReady) return;
  try { await run(SYS_PY, ["-c", "import bpy"]); }
  catch {
    log("Blender (bpy) kuruluyor…");
    await run(SYS_PY, ["-m", "pip", "install", "-q", "bpy==5.3.1"]);
  }
  bpyReady = true;
}

async function renderBlocky(prod, dir) {
  const plan = prod.plan || {};
  await ensureBpy();
  const W = 720, H = 1280;          // 720p çizilir, 1080p'ye Lanczos ile büyütülür (CPU süresi yarıya iner)
  const spec = { format: plan.format || "time_levels", subject: plan.subject || "tower", labels: (plan.labels || []).slice(0, 3),
    palette: plan.palette || "sunny", seed: Number(plan.seed) || 1, w: W, h: H, light: "FLAT", fps: 30,
    // süre her videoda biraz farklı (aynı kalıp izlenimi vermesin)
    seconds_per_part: 3.7 + ((Number(plan.seed) || 1) % 11) / 10 };
  const sv = Number(plan.seed) || 1;
  const labelY = [230, 300, 360][sv % 3];
  const labelCols = [["white", "white", "0x3CD6FF"], ["0xFFE066", "0xFFE066", "0xFF5C8A"], ["white", "0xB8F2E6", "0xFFD23F"]][(sv >> 2) % 3];
  const hookTop = (sv >> 4) % 2 === 1;
  const specFile = path.join(dir, "blocky.json");
  await writeFile(specFile, JSON.stringify(spec));
  const outDir = path.join(dir, "bl");
  await run(SYS_PY, [path.join(BLOCKY_DIR, "scene.py"), specFile, outDir], { cwd: dir });
  const meta = JSON.parse(await readFile(path.join(outDir, "meta.json"), "utf8"));
  meta.seed = spec.seed;
  const metaFile = path.join(dir, "meta.json");
  await writeFile(metaFile, JSON.stringify(meta));
  const wav = path.join(dir, "sfx.wav");
  await run(PY, [path.join(BLOCKY_DIR, "sfx.py"), metaFile, wav, plan.theme || "building"]);

  await run("cp", ["-r", FONT_DIR, path.join(dir, "fonts")]).catch(() => {});
  const anton = "fonts/Anton-Regular.ttf";
  const esc = (t) => escDraw(String(t).toUpperCase().slice(0, 18));
  const draws = meta.parts.map((p, i) => {
    const last = i === meta.parts.length - 1;
    const col = labelCols[Math.min(i, 2)] || (last ? "0x3CD6FF" : "white");
    // etiket: girişte hafif büyüyüp oturur
    const fs = `150+40*max(0\\,1-(t-${p.start.toFixed(2)})*4)`;
    return `drawtext=fontfile=${anton}:text='${esc(p.label)}':fontsize=${fs}:fontcolor=${col}:borderw=10:bordercolor=black:` +
      `x=(w-tw)/2:y=${labelY}:enable='between(t,${p.start.toFixed(2)},${p.end.toFixed(2)})'`;
  });
  const hook = String(plan.hook || "").trim();
  if (hook) draws.push(`drawtext=fontfile=${anton}:text='${escDraw(hook.slice(0, 28))}':fontsize=64:fontcolor=white:borderw=6:bordercolor=black:x=(w-tw)/2:y=${hookTop ? labelY + 210 : "h-360"}:enable='between(t,0,${(meta.parts[0]?.end ?? 4).toFixed(2)})'`);
  const handle = String(prod._handle || "").replace(/[^@\w.]/g, "");
  if (handle) draws.push(`drawtext=${DRAWFONT}:text='${handle}':fontsize=34:fontcolor=white@0.85:borderw=3:bordercolor=black@0.5:x=(w-tw)/2:y=h-150`);
  const out = path.join(dir, "blocky.mp4");
  await ffmpeg(["-framerate", String(meta.fps), "-i", "bl/frames/%04d.png", "-i", "sfx.wav", "-map", "0:v", "-map", "1:a",
    "-vf", `scale=1080:1920:flags=lanczos,setsar=1,${draws.join(",")}`, "-preset", "veryfast", "-crf", "20", ...MOBILE_MP4, "-shortest", out], dir);
  const thumb = path.join(dir, "thumb.jpg");
  await ffmpeg(["-ss", String(Math.max(0, meta.seconds - 1.2)), "-i", out, "-frames:v", "1", "-q:v", "3", thumb], dir);
  return { final: out, thumb, total: meta.seconds };
}

/* ───────────── YouTube: parça parça (resumable) yükleme ───────────── */

async function ytAccount(channelId) {
  const { data } = await sb.from("youtube_accounts").select("*").eq("channel_id", channelId).maybeSingle();
  return data;
}

// Kritik yazma: sessizce başarısız olmasın
async function must(q, what) {
  const { error } = await q;
  if (error) throw new Error(`${what}: ${error.message}`);
}

// ───── Uzun videoların yeri: Kaggle özel veri seti (ücretsiz, yüksek kota, Drive'ı doldurmaz) ─────
let kaggleCliReady = false;
async function kaggleCli(args) {
  if (!kaggleCliReady) {
    try { await run("kaggle", ["--version"]); }
    catch { await run("python3", ["-m", "pip", "install", "-q", "--upgrade", "kaggle"]); }
    kaggleCliReady = true;
  }
  return run("kaggle", args);
}

const KAGGLE_OWNER = () => process.env.KAGGLE_USERNAME || "";

async function kaggleDatasetUpload(file, title, slugBase) {
  if (!KAGGLE_OWNER() || !(process.env.KAGGLE_KEY || process.env.KAGGLE_API_TOKEN)) throw new Error("Kaggle kimliği işçiye gelmedi (KAGGLE_USERNAME/KAGGLE_KEY)");
  const slug = slugBase.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50);
  const dir = await mkdtemp(path.join(tmpdir(), "kds-"));
  try {
    // Dosyayı kopyalamadan sabit bağla (3 GB'ı iki kez yazmayalım; ikisi de /tmp'de)
    await run("ln", [file, path.join(dir, "video.mp4")]);
    const t = String(title).replace(/[^\w .,&|-]+/g, " ").replace(/\s+/g, " ").trim();
    const meta = { title: (t.length >= 6 ? t : `${t} video`).slice(0, 50), id: `${KAGGLE_OWNER()}/${slug}`, licenses: [{ name: "CC0-1.0" }] };
    await writeFile(path.join(dir, "dataset-metadata.json"), JSON.stringify(meta));
    await kaggleCli(["datasets", "create", "-p", dir, "-q"]);
    return { id: `kaggle:${KAGGLE_OWNER()}/${slug}`, link: `https://www.kaggle.com/datasets/${KAGGLE_OWNER()}/${slug}` };
  } finally { await rm(dir, { recursive: true, force: true }); }
}

/** Bir kerelik: uygulamanın Drive'a koyduğu her şeyi kalıcı siler, o videoları Kaggle'a yeniden üretir. */
async function purgeDriveOnce() {
  const { data: flag } = await sb.from("app_settings").select("value").eq("key", "drive_purge").maybeSingle();
  if (flag?.value !== true) return;
  await must(sb.from("app_settings").upsert({ key: "drive_purge", value: false }), "drive_purge bayrağı"); // iki işçi aynı anda yapmasın
  const { data: accs } = await sb.from("youtube_accounts").select("channel_id, refresh_token");
  const seen = new Set();
  for (const acc of accs || []) {
    if (seen.has(acc.refresh_token)) continue;
    seen.add(acc.refresh_token);
    try {
      const token = await accessToken(acc.refresh_token);
      // drive.file kapsamı yalnızca uygulamanın oluşturduğu dosyaları listeler: kullanıcının kendi dosyalarına dokunulamaz
      const list = await fetch("https://www.googleapis.com/drive/v3/files?pageSize=1000&fields=files(id,name)&q=trashed%3Dfalse", { headers: { Authorization: `Bearer ${token}` } }).then((r) => r.json());
      for (const f of list.files || []) {
        const r = await fetch(`https://www.googleapis.com/drive/v3/files/${f.id}`, { method: "DELETE", headers: { Authorization: `Bearer ${token}` } });
        log(`Drive'dan silindi (${r.status}): ${f.name}`);
      }
    } catch (e) { log("Drive temizliği:", e.message); }
  }
  // Drive'daki uzun videolar yeniden üretilip Kaggle'a konacak
  await sb.from("productions").update({ status: "queued", attempts: 0, error: null, drive_file_id: null, drive_link: null })
    .eq("kind", "ambient").or("drive_file_id.not.is.null,error.ilike.%storageQuotaExceeded%");
}

// YouTube'a otomatik yükleme yok (kullanıcı kararı). Uzun ambiyans videoları kanalın Google Drive klasörüne,
// shortlar Supabase deposuna konur; kullanıcı Üretim sayfasından indirip YouTube'a elle yükler.
const safeName = (t) => String(t || "video").replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 90) || "video";

async function processProduction(prod) {
  const dir = await mkdtemp(path.join(tmpdir(), "prod-"));
  // Uzun işlerde "takıldı" sanılmasın: 5 dk'da bir canlılık sinyali
  const alive = setInterval(() => { sb.from("productions").update({ status: "rendering" }).eq("id", prod.id).then(() => {}, () => {}); }, 5 * 60e3);
  log(`üretim ${prod.id} (${prod.kind}) başladı: ${prod.title}`);
  try {
    const { data: ch } = await sb.from("channels").select("name, settings").eq("id", prod.channel_id).single();
    prod._handle = ch?.settings?.handle || "";

    if (prod.kind === "text_short" || prod.kind === "blocky_short" || prod.kind === "quran_short") {
      const { final, thumb, total } = prod.kind === "blocky_short" ? await renderBlocky(prod, dir)
        : prod.kind === "quran_short" ? await renderQuran(prod, dir) : await renderTextShort(prod, dir);
      const base = `productions/${prod.id}`;
      await upload(`${base}/video.mp4`, final, "video/mp4");
      await upload(`${base}/thumb.jpg`, thumb, "image/jpeg");
      await must(sb.from("productions").update({ status: "rendered", duration_sec: Math.round(total),
        video_path: `${base}/video.mp4`, thumb_path: `${base}/thumb.jpg`, error: null }).eq("id", prod.id), "üretim kaydı");
      return;
    }

    // Yalnızca kaydı açılmış türev short kadar kesit kurgula
    const { data: kids } = await sb.from("productions").select("*").eq("parent_id", prod.id).order("created_at");
    prod.plan = { ...(prod.plan || {}), shorts: (prod.plan?.shorts || []).slice(0, kids?.length ?? 0) };
    const { final, thumb, total, credits, shorts } = await renderAmbient(prod, dir);
    const creditTxt = credits.length ? `\n\nSounds: ${credits.join("; ")}` : "";
    const base = `productions/${prod.id}`;
    await upload(`${base}/thumb.jpg`, thumb, "image/jpeg");
    const drive = await kaggleDatasetUpload(final, safeName(prod.seo?.title || prod.title), `${safeName(ch?.name || "kanal")}-${prod.id.slice(0, 8)}`);
    log(`ambiyans Kaggle veri setine kondu: ${drive.link}`);
    // Açıklamaya ses kaynakları eklenir (CC0 olsa da kaynak göstermek iyi)
    const seo = creditTxt ? { ...prod.seo, description: `${prod.seo?.description || ""}${creditTxt}` } : prod.seo;
    await must(sb.from("productions").update({ status: "rendered", drive_file_id: drive.id, drive_link: drive.link,
      thumb_path: `${base}/thumb.jpg`, seo, duration_sec: total, error: null }).eq("id", prod.id), "üretim kaydı");

    for (const [i, s] of shorts.entries()) {
      const kid = kids?.[i];
      if (!kid) continue;
      try {
        const kb = `productions/${kid.id}`;
        await upload(`${kb}/video.mp4`, s.file, "video/mp4");
        await must(sb.from("productions").update({ status: "rendered", video_path: `${kb}/video.mp4`, duration_sec: Math.round(s.len), error: null }).eq("id", kid.id), "short kaydı");
      } catch (e) {
        await sb.from("productions").update({ status: "failed", error: e.message.slice(0, 2000) }).eq("id", kid.id); // best-effort: ana video yine de hazır
      }
    }
  } catch (e) {
    log(`üretim ${prod.id} HATA`, e.message);
    const permanent = /bağlı değil|stok görüntü bulunamadı|yazı satırı yok|Drive izni yok|storageQuotaExceeded/.test(e.message);
    await sb.from("productions").update({
      status: permanent || prod.attempts >= 3 ? "failed" : "queued", error: e.message.slice(0, 4000),
    }).eq("id", prod.id);
  } finally {
    clearInterval(alive);
    await rm(dir, { recursive: true, force: true });
  }
}

const ON_KAGGLE = Boolean(process.env.KAGGLE_KERNEL_RUN_TYPE || process.env.KAGGLE_URL_BASE);
// Kaggle'da kuyruk bu kadar dakika boş kalırsa çık (GPU kotası boşa harcanmasın)
// Modal: kapsayıcı dakika başı ücretli → kuyruk 3 dk boş kalınca çık (Vercel gerekince yeniden başlatır)
const ON_MODAL = Boolean(process.env.MODAL_TASK_ID || process.env.ON_MODAL);
const IDLE_EXIT_MS = Number(process.env.IDLE_EXIT_MIN || (ON_KAGGLE ? 25 : ON_MODAL ? 3 : 0)) * 60e3;

// Kaggle oturumu saatlerce sürer: repo'yu 10 dk'da bir güncelle ki düzeltmeler yeni oturumu beklemeden devreye girsin
let lastPull = Date.now();
async function pullIfDue() {
  if (Date.now() - lastPull < 10 * 60e3) return;
  lastPull = Date.now();
  await new Promise((resolve) => {
    const p = spawn("git", ["-C", path.join(HERE, ".."), "pull", "--ff-only", "-q"], { stdio: "ignore" });
    p.on("close", resolve); p.on("error", resolve); // best-effort: çekemezse eski kodla devam
  });
}

async function runOnce(runStarted = Date.now()) {
  // Panelde "worker son çalışma" göstermek için
  await sb.from("app_settings").upsert({
    key: "worker_heartbeat",
    value: { at: new Date().toISOString(), pexels: Boolean(PEXELS || PIXABAY), stock: PEXELS ? "pexels" : PIXABAY ? "pixabay" : null, youtube: process.env.YOUTUBE_UPLOAD_ENABLED === "true" },
  });

  // takılı kalmış işleri geri al (90 dk'dan eski 'rendering')
  await sb.from("render_jobs").update({ status: "queued" })
    .eq("status", "rendering").lt("updated_at", new Date(Date.now() - 90 * 60e3).toISOString());

  if (!ON_KAGGLE && !ON_MODAL) {
    const { data: mode } = await sb.from("app_settings").select("value").eq("key", "worker_mode").maybeSingle();
    if (mode?.value === "kaggle") {
      if (!runOnce._warned) { log("seslendirme/video artık Kaggle'da yapılıyor; bu bilgisayar iş almıyor"); runOnce._warned = true; }
      return;
    }
  }
  // Eski betikle başlamış Kaggle oturumu: Kaggle kimliği yok → çık (kod 3), panel yeni betikle yeniden başlatır
  if (ON_KAGGLE && !(process.env.KAGGLE_USERNAME && (process.env.KAGGLE_KEY || process.env.KAGGLE_API_TOKEN))) {
    log("Kaggle kimliği bu oturumda yok; güncel betikle yeniden başlatılmak için çıkılıyor");
    process.exit(3);
  }
  await purgeDriveOnce().catch((e) => log("Drive temizliği başarısız:", e.message));
  while (Date.now() - runStarted < TIME_BUDGET_MS) {
    if (ON_KAGGLE) await pullIfDue();
    if (await codeChanged()) break;
    const { data, error } = await sb.rpc("claim_render_job");
    if (error) throw new Error(`claim: ${error.message}`);
    const job = Array.isArray(data) ? data[0] : data;
    if (!job) {
      // v3 sessiz kanallar: ambiyans videoları ve yazılı shortlar
      const { data: pd, error: pe } = await sb.rpc("claim_production");
      if (pe) { log("üretim kuyruğu:", pe.message); break; }
      const prod = Array.isArray(pd) ? pd[0] : pd;
      if (!prod) break;
      await processProduction(prod);
      lastWorkAt = Date.now();
      continue;
    }
    await processJob(job);
    lastWorkAt = Date.now();
    // Ses bitince video/short işlerinin hemen kuyruğa girmesi için otomatik pilotu tetikle (best-effort)
    try { await sb.rpc("autopilot_tick"); } catch { /* sorun değil, cron 30 dk'da bir zaten çalışır */ }
  }

  if (process.env.YOUTUBE_UPLOAD_ENABLED === "true") {
    const { data: items } = await sb.from("publish_queue").select("*")
      .eq("status", "queued").in("platform", ["youtube", "youtube_shorts"]).order("created_at").limit(5);
    for (const item of items || []) {
      if (Date.now() - runStarted > TIME_BUDGET_MS) break;
      await publishItem(item);
    }
  }
  if (!process.argv.includes("--loop")) log("bitti");
}

export { renderVideo, buildAss, loopSegment, buildBed, renderTextShort, renderBlocky, renderQuran, splitVerse, ambientThumb, encodeAac, textAss };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** --loop: bilgisayarda sürekli çalış (2 dk'da bir kuyruğa bak). Hata olursa logla ve devam et. */
/* ───────────── güç tanılama (yalnızca okur, ayar değiştirmez) ─────────────
 * Bilgisayar gece işi yarıda bırakıp kapanıyor/uyuyorsa sebebini görmek için: güç planı zaman aşımları,
 * pil durumu ve son 48 saatin kapanma/uyku/uyanma olayları app_settings.worker_power_report'a yazılır. */
const POWER_PS = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
$since = (Get-Date).AddHours(-48)
$ids = 1,12,13,41,42,107,109,506,507,1074,1076,6005,6006,6008
$ev = Get-WinEvent -FilterHashtable @{LogName='System'; StartTime=$since; Id=$ids} -MaxEvents 80 |
  ForEach-Object { [pscustomobject]@{ t = $_.TimeCreated.ToString('s'); id = $_.Id; src = $_.ProviderName;
    msg = (($_.Message -split "\r?\n")[0..2] -join ' ').Substring(0, [Math]::Min(300, (($_.Message -split "\r?\n")[0..2] -join ' ').Length)) } }
$q = (powercfg /query SCHEME_CURRENT SUB_SLEEP) -join "\n"
$btn = (powercfg /query SCHEME_CURRENT SUB_BUTTONS) -join "\n"
$scheme = (powercfg /getactivescheme) -join ' '
$avail = (powercfg /a) -join "\n"
$bat = Get-CimInstance Win32_Battery | Select-Object Name, BatteryStatus, EstimatedChargeRemaining
$cs = Get-CimInstance Win32_ComputerSystem | Select-Object Manufacturer, Model, PCSystemType
$au = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings' | Select-Object ActiveHoursStart, ActiveHoursEnd
# Kernel-Power 41 ayrıntısı: BugcheckCode (0 = mavi ekran yok, ani güç kaybı/donma), PowerButtonTimestamp (0 değilse güç tuşu)
$k41 = Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Microsoft-Windows-Kernel-Power'; Id=41; StartTime=$since} -MaxEvents 10 |
  ForEach-Object { $x = [xml]$_.ToXml(); $d = @{}; $x.Event.EventData.Data | ForEach-Object { $d[$_.Name] = $_.'#text' };
    [pscustomobject]@{ t = $_.TimeCreated.ToString('s'); bugcheck = $d.BugcheckCode; p1 = $d.BugcheckParameter1;
      sleep = $d.SleepInProgress; button = $d.PowerButtonTimestamp; long_button = $d.LongPowerButtonPressDetected; conn = $d.ConnectedStandbyInProgress } }
$whea = Get-WinEvent -FilterHashtable @{LogName='System'; ProviderName='Microsoft-Windows-WHEA-Logger'; StartTime=$since.AddDays(-5)} -MaxEvents 20 |
  ForEach-Object { [pscustomobject]@{ t = $_.TimeCreated.ToString('s'); id = $_.Id; msg = (($_.Message -split "\r?\n")[0..3] -join ' ') } }
$bug = Get-WinEvent -FilterHashtable @{LogName='System'; Id=1001; StartTime=$since.AddDays(-5)} -MaxEvents 10 |
  ForEach-Object { [pscustomobject]@{ t = $_.TimeCreated.ToString('s'); src = $_.ProviderName; msg = (($_.Message -split "\r?\n")[0..2] -join ' ') } }
$dumps = Get-ChildItem 'C:\Windows\Minidump' -ErrorAction SilentlyContinue | Select-Object Name, LastWriteTime, Length
$mem = Get-CimInstance Win32_PhysicalMemory | Select-Object Capacity, Speed, Manufacturer, PartNumber
$os = Get-CimInstance Win32_OperatingSystem | Select-Object TotalVisibleMemorySize, FreePhysicalMemory, Caption, BuildNumber
$cpu = Get-CimInstance Win32_Processor | Select-Object Name, NumberOfCores, NumberOfLogicalProcessors, CurrentClockSpeed, MaxClockSpeed
$batt = Get-CimInstance -Namespace root\wmi -ClassName BatteryFullChargedCapacity | Select-Object FullChargedCapacity
$battd = Get-CimInstance -Namespace root\wmi -ClassName BatteryStaticData | Select-Object DesignedCapacity
$temp = Get-CimInstance -Namespace root\wmi -ClassName MSAcpi_ThermalZoneTemperature | ForEach-Object { [math]::Round($_.CurrentTemperature / 10 - 273.15, 1) }
[pscustomobject]@{ at = (Get-Date).ToString('s'); scheme = $scheme; sleep = $q; buttons = $btn; available = $avail;
  battery = $bat; battery_full = $batt; battery_design = $battd; system = $cs; cpu = $cpu; memory = $mem; os = $os;
  temps_c = @($temp); update_active_hours = $au; kernel_power_41 = @($k41); whea = @($whea); bugcheck = @($bug);
  minidumps = @($dumps); events = @($ev) } | ConvertTo-Json -Depth 4 -Compress
`;

async function powerReport() {
  if (!IS_WIN) return;
  try {
    const out = await new Promise((resolve, reject) => {
      const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", POWER_PS],
        { windowsHide: true });
      let buf = "";
      p.stdout.on("data", (d) => (buf += d));
      p.on("error", reject);
      p.on("close", () => resolve(buf));
      setTimeout(() => p.kill(), 60_000);
    });
    const report = JSON.parse(out.trim() || "{}");
    await sb.from("app_settings").upsert({ key: "worker_power_report", value: report });
    log("güç raporu kaydedildi");
  } catch (e) { log("güç raporu alınamadı:", e.message); }
}

/* ───────────── işlemci üst sınırı (yalnızca panelde/DB'de istenirse) ─────────────
 * app_settings.power_cap = { max_ac: 80 } → şarjdayken işlemci en yüksek durumu %80 (turbo kapanır, ısı düşer).
 * Kullanıcı onayıyla istenir; uygulanınca sonucu aynı kayda yazılır. Geri almak için max_ac: 100. */
async function applyPowerCap() {
  if (!IS_WIN) return;
  const { data } = await sb.from("app_settings").select("value").eq("key", "power_cap").maybeSingle();
  const want = Number(data?.value?.max_ac);
  if (!want || want < 50 || want > 100 || data?.value?.applied_max_ac === want) return;
  const run = (args) => new Promise((resolve) => {
    const p = spawn("powercfg", args, { windowsHide: true });
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (code) => resolve({ code, out: out.trim().slice(0, 500) }));
    p.on("error", (e) => resolve({ code: -1, out: e.message }));
  });
  const set = await run(["/setacvalueindex", "SCHEME_CURRENT", "SUB_PROCESSOR", "PROCTHROTTLEMAX", String(want)]);
  const act = await run(["/setactive", "SCHEME_CURRENT"]);
  const q = await run(["/query", "SCHEME_CURRENT", "SUB_PROCESSOR", "PROCTHROTTLEMAX"]);
  // Çıktı Windows diline göre değişir ("Current AC Power Setting Index" / "Geçerli AC Güç Ayarı Dizini");
  // AC satırı her dilde "AC" içerir ve 0x… değeriyle biter
  const acLine = q.out.split(/\r?\n/).find((l) => /\bAC\b/.test(l) && /0x[0-9a-f]+/i.test(l));
  const m = acLine?.match(/0x([0-9a-f]+)/i);
  const now = m ? parseInt(m[1], 16) : (set.code === 0 && act.code === 0 ? want : null);
  await sb.from("app_settings").upsert({
    key: "power_cap",
    value: { ...data.value, applied_max_ac: now === want ? want : null, applied_at: new Date().toISOString(),
      result: { set: set.code, active: act.code, current_ac: now, query: q.out.slice(-400) } },
  });
  log(now === want ? `işlemci üst sınırı şarjda %${want} yapıldı` : `işlemci sınırı uygulanamadı (şu an: ${now})`);
}

/* ───────────── canlılık + işlemci izleme ─────────────
 * Uzun işlerde de 3 dakikada bir heartbeat yazılır; Windows'ta en çok işlemci kullanan 6 süreç
 * (3 sn aralıklı iki ölçümün farkı, tüm çekirdeklere göre %) app_settings.worker_cpu'ya kaydedilir. */
const CPU_PS = String.raw`
$n = [Environment]::ProcessorCount
$a = @{}; Get-Process | ForEach-Object { if ($_.CPU) { $a[$_.Id] = $_.CPU } }
Start-Sleep -Seconds 3
Get-Process | Where-Object { $_.CPU -and $a.ContainsKey($_.Id) } |
  ForEach-Object { [pscustomobject]@{ name = $_.ProcessName; pct = [math]::Round(($_.CPU - $a[$_.Id]) / 3 / $n * 100, 1); mb = [math]::Round($_.WorkingSet64 / 1MB) } } |
  Sort-Object pct -Descending | Select-Object -First 6 | ConvertTo-Json -Compress`;

function startMonitor() {
  const tick = async () => {
    try {
      await sb.from("app_settings").upsert({
        key: "worker_heartbeat",
        value: { at: new Date().toISOString(), busy: true, pexels: Boolean(PEXELS || PIXABAY), stock: PEXELS ? "pexels" : PIXABAY ? "pixabay" : null },
      });
      if (!IS_WIN) return;
      const out = await new Promise((resolve) => {
        const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", CPU_PS], { windowsHide: true });
        let buf = ""; p.stdout.on("data", (d) => (buf += d)); p.on("close", () => resolve(buf)); p.on("error", () => resolve(""));
        setTimeout(() => p.kill(), 20_000);
      });
      const top = JSON.parse(out.trim() || "[]");
      await sb.from("app_settings").upsert({ key: "worker_cpu", value: { at: new Date().toISOString(), threads: THREADS, top } });
    } catch { /* izleme hatası işi bozmasın */ }
  };
  setTimeout(tick, 15_000);
  setInterval(tick, 180_000).unref();
}

/** Aynı bilgisayarda ikinci worker açılmasın (başlangıç kısayolu + elle açma iki ses modelini birden yüklüyordu). */
async function singleInstance() {
  const lock = path.join(HERE, "worker.lock");
  try {
    const old = Number((await readFile(lock, "utf8")).trim());
    if (old && old !== process.pid) {
      try { process.kill(old, 0); log(`başka bir worker zaten çalışıyor (pid ${old}); bu pencere kapanıyor`); process.exit(3); }
      catch { /* eski süreç ölmüş, kilidi devral */ }
    }
  } catch { /* kilit yok */ }
  await writeFile(lock, String(process.pid));
}

async function main() {
  if (!sb) throw new Error("SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY tanımlı değil (.env dosyasını kontrol et)");
  if (process.argv.includes("--loop")) await singleInstance();
  if (process.argv.includes("--loop")) {
    await powerReport();
    try { await applyPowerCap(); } catch (e) { log("işlemci sınırı:", e.message); }
    startMonitor();
    // worker_pause "boşalt ve yeniden başla" anlamında kullanılır: yeni worker açılınca kaldırılır
    await sb.from("app_settings").delete().eq("key", "worker_pause");
  }
  if (!process.argv.includes("--loop")) return runOnce();
  const every = Number(process.env.WORKER_INTERVAL_SEC || (ON_MODAL ? 30 : 120)) * 1000;
  log(`worker sürekli modda; ${every / 1000} sn'de bir kuyruğa bakılacak. Kapatmak için pencereyi kapat.`);
  // Kod güncellenince (render.mjs) kendini kapat: çalıştırıcı (calistir.ps1) 30 sn sonra yeni sürümle açar
  // render.mjs yanında bağımlılık listesi de izlenir: yeni paket (ör. faster-whisper) yeniden kurulum ister
  const watched = [fileURLToPath(import.meta.url), path.join(HERE, "requirements.txt"), path.join(HERE, "package.json")];
  const mtimes = async () => (await Promise.all(watched.map((f) => stat(f).then((x) => x.mtimeMs).catch(() => 0)))).join(",");
  const startedMtime = await mtimes();
  codeChanged = async () => {
    try { return (await mtimes()) !== startedMtime; } catch { return false; }
  };
  for (;;) {
    try { await runOnce(); } catch (e) { log("tur hatası:", e.message); }
    if (ON_KAGGLE) await pullIfDue();
    if (await codeChanged()) { log("worker kodu güncellendi, yeniden başlatılıyor"); process.exit(0); }
    if (IDLE_EXIT_MS && Date.now() - lastWorkAt > IDLE_EXIT_MS) { log("kuyruk boş, çıkılıyor"); process.exit(4); } // 4: Kaggle döngüsü yeniden başlatmasın
    await sleep(every);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
