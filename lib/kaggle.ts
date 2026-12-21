import "server-only";
import { db } from "./supabase";

/**
 * Ses ve video üretimini Kaggle'ın ücretsiz GPU'sunda çalıştırır (haftada ~30 saat, kart gerekmez).
 * Kuyrukta iş varken ve Kaggle'da çalışan bir oturum yokken worker betiğini yeni sürüm olarak gönderir;
 * Kaggle betiği depoyu klonlar, ses modelini kurar, worker'ı kuyruk boşalana kadar çalıştırır.
 *
 * Env: KAGGLE_USERNAME + (KAGGLE_API_TOKEN [yeni "API token", Bearer] ya da KAGGLE_KEY [eski kaggle.json, Basic])
 * Gizli anahtarlar betiğe gönderim anında sunucuda eklenir; betik ÖZEL (private) tutulur.
 */
const API = "https://api.kaggle.com/v1/kernels.KernelsApiService";
const KERNEL_TITLE = "Icerik Ajani v2 Worker";
const KERNEL_SLUG = "icerik-ajani-v2-worker"; // Kaggle adresi başlıktan üretir: "Icerik Ajani v2 Worker" → icerik-ajani-v2-worker
const REPO = process.env.GITHUB_REPO || "cliptex/icerik-ajaniv2";

export function kaggleConfigured(): boolean {
  return Boolean(process.env.KAGGLE_USERNAME && (process.env.KAGGLE_API_TOKEN || process.env.KAGGLE_KEY));
}

function authHeader(): string {
  if (process.env.KAGGLE_API_TOKEN) return `Bearer ${process.env.KAGGLE_API_TOKEN}`;
  const basic = Buffer.from(`${process.env.KAGGLE_USERNAME}:${process.env.KAGGLE_KEY}`).toString("base64");
  return `Basic ${basic}`;
}

async function call<T>(method: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${API}/${method}`, {
    method: "POST",
    cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: authHeader(), "User-Agent": "icerik-ajaniv2/1.0" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Kaggle ${method} ${res.status}: ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : {}) as T;
}

/** Kaggle oturumu çalışıyor ya da sırada mı? (durum adı ya da sayı olarak gelebilir) */
/** n. paralel işçinin betik adı: 1 → icerik-ajani-v2-worker, 2 → icerik-ajani-v2-worker-2 */
const slugOf = (n: number) => (n <= 1 ? KERNEL_SLUG : `${KERNEL_SLUG}-${n}`);
const titleOf = (n: number) => (n <= 1 ? KERNEL_TITLE : `${KERNEL_TITLE} ${n}`);
const keyOf = (base: string, n: number) => (n <= 1 ? base : `${base}_${n}`);

export async function kaggleSessionBusy(n = 1): Promise<{ busy: boolean; status: string; failure?: string; raw?: unknown }> {
  try {
    const r = await call<{ status?: string | number; failureMessage?: string }>("GetKernelSessionStatus", {
      userName: process.env.KAGGLE_USERNAME, kernelSlug: slugOf(n),
    });
    // Proto3 JSON varsayılan değeri (QUEUED = 0) hiç göndermez: alan yoksa oturum SIRADA demektir
    const s = r.status === undefined || r.status === null || r.status === "" ? "QUEUED" : String(r.status).toUpperCase();
    const busy = /QUEUED|RUNNING|NEW_SCRIPT|CANCEL_REQUESTED/.test(s) || ["0", "1", "4", "6"].includes(s);
    return { busy, status: s, failure: r.failureMessage, raw: r };
  } catch (e) {
    // Betik hiç gönderilmediyse Kaggle 404 ya da 403 (kernels.get izni yok) döner: meşgul değil
    if (/404|not found|403|PERMISSION_DENIED/i.test((e as Error).message)) return { busy: false, status: "YOK" };
    throw e;
  }
}

/** Son oturumun günlüğünün sonu (hata ayıklama için): satırlar JSON dizisi olarak gelir */
export async function kaggleLogTail(chars = 3000, n = 1): Promise<string | null> {
  try {
    const r = await call<{ log?: string }>("ListKernelSessionOutput", {
      userName: process.env.KAGGLE_USERNAME, kernelSlug: slugOf(n),
    });
    if (!r.log) return null;
    let text = r.log;
    try {
      const items = JSON.parse(r.log) as { data?: string }[];
      text = items.map((i) => i.data ?? "").join("");
    } catch { /* düz metin */ }
    return text.slice(-chars);
  } catch (e) {
    return `günlük alınamadı: ${(e as Error).message.slice(0, 200)}`;
  }
}

function pyStr(v: string | undefined): string {
  return JSON.stringify(v ?? "");
}

/** Kaggle'da çalışacak betik (Python). Gizli değerler sadece bu özel betiğin içinde yer alır. */
export function kernelSource(): string {
  const env: Record<string, string | undefined> = {
    SUPABASE_URL: process.env.SUPABASE_URL,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    PIXABAY_API_KEY: process.env.PIXABAY_API_KEY,
    PEXELS_API_KEY: process.env.PEXELS_API_KEY,
    TMDB_API_KEY: process.env.TMDB_API_KEY,
    YOUTUBE_UPLOAD_ENABLED: process.env.YOUTUBE_UPLOAD_ENABLED,
    // v3 sessiz kanallar: YouTube'a doğrudan yükleme ve CC0 doğa sesleri
    GOOGLE_CLIENT_ID: process.env.GOOGLE_CLIENT_ID,
    GOOGLE_CLIENT_SECRET: process.env.GOOGLE_CLIENT_SECRET,
    FREESOUND_API_KEY: process.env.FREESOUND_API_KEY,
    // Uzun ambiyans videoları işçinin kendi hesabında özel veri seti olarak saklanır
    KAGGLE_USERNAME: process.env.KAGGLE_USERNAME,
    KAGGLE_KEY: process.env.KAGGLE_KEY,
    KAGGLE_API_TOKEN: process.env.KAGGLE_API_TOKEN,
  };
  const envLines = Object.entries(env)
    .filter(([, v]) => v)
    .map(([k, v]) => `os.environ[${pyStr(k)}] = ${pyStr(v)}`)
    .join("\n");
  return `# İçerik Ajanı worker — Kaggle GPU üzerinde seslendirme + video (otomatik gönderilir, elle düzenleme)
import os, subprocess, shutil, sys, time
${envLines}
os.environ["MAX_UPLOAD_MB"] = "48"
os.environ["TIME_BUDGET_MIN"] = "600"
os.environ["TTS_COOLDOWN_SEC"] = "0"
os.environ["IDLE_EXIT_MIN"] = "25"
os.environ["WORKER_INTERVAL_SEC"] = "60"
# Büyük dosyalar /tmp'de: /kaggle/working çıktı olarak kaydedilir, model/ortam orada şişirmesin
os.environ["HF_HOME"] = "/tmp/hf"
os.environ["TQDM_DISABLE"] = "1"

def sh(cmd):
    print("$", cmd, flush=True)
    subprocess.run(cmd, shell=True, check=True)

W = "/kaggle/working"
shutil.rmtree(f"{W}/repo", ignore_errors=True)
sh(f"git clone --depth 1 https://github.com/${REPO} {W}/repo")
if not shutil.which("ffmpeg"):
    sh("apt-get -qq update && apt-get -qq install -y ffmpeg fonts-dejavu-core > /dev/null")
# Node 22
if not os.path.exists("/tmp/node/bin/node"):
    sh("curl -fsSL https://nodejs.org/dist/v22.12.0/node-v22.12.0-linux-x64.tar.xz | tar -xJ -C /tmp && mv /tmp/node-v22.12.0-linux-x64 /tmp/node")
os.environ["PATH"] = "/tmp/node/bin:" + os.environ["PATH"]
sh(f"cd {W}/repo/worker && npm ci --omit=dev --no-audit --no-fund")
# Ses modeli Kaggle'ın Python 3.13'ünde çalışmıyor (transformers 4.46 uyumsuz, "LlamaModel" hatası).
# uv ile yalıtılmış Python 3.11 ortamı kur: dizüstünde çalışan ortamın aynısı, Kaggle paketleriyle çakışmaz.
sh("curl -LsSf https://astral.sh/uv/install.sh | sh")
# Kurulum yeri imaja göre değişiyor (~/.local/bin ya da /usr/local/bin): PATH'ten bul
UV = shutil.which("uv") or next((p for p in [os.path.expanduser("~/.local/bin/uv"), "/usr/local/bin/uv", os.path.expanduser("~/.cargo/bin/uv")] if os.path.exists(p)), "uv")
VENV = "/tmp/tts-venv"
if not os.path.exists(f"{VENV}/bin/python"):
    sh(f"{UV} venv -q {VENV} --python 3.11")
PY = f"{VENV}/bin/python"
sh(f"{UV} pip install -q --python {PY} -r {W}/repo/worker/requirements.txt")
# İş almadan önce modelin yüklenebildiğini doğrula (kurulum bozuksa işleri boşuna düşürme)
sh(f'{PY} -c "import torch, chatterbox.mtl_tts; print(torch.__version__, torch.cuda.is_available())"')
os.environ["PYTHON"] = PY
t0 = time.time()
# Worker kod güncellenince 0 ile çıkar: süre kaldıkça yeniden başlat (bağımlılık değiştiyse yeniden kur)
while True:
    r = subprocess.run(f"cd {W}/repo/worker && npm ci --omit=dev --no-audit --no-fund -s && node render.mjs --loop", shell=True)
    print(f"worker bitti: kod {r.returncode}, {int(time.time() - t0)} sn", flush=True)
    if r.returncode != 0 or time.time() - t0 > 540 * 60:
        break
    subprocess.run(f"{UV} pip install -q --python {PY} -r {W}/repo/worker/requirements.txt", shell=True)
shutil.rmtree(f"{W}/repo", ignore_errors=True)
`;
}

/**
 * Kuyrukta iş varsa ve Kaggle boştaysa worker'ları başlatır. Otomatik pilotun her turunda çağrılır.
 * CPU'da seslendirme yavaş (~12× gerçek zaman) olduğundan app_settings.kaggle_workers (varsayılan 2)
 * kadar paralel betik çalıştırılır; işler claim_render_job ile kilitli alındığından çakışmaz.
 */
export async function dispatchKaggleIfNeeded(): Promise<string | null> {
  if (!kaggleConfigured()) return null;
  const { data: mode } = await db().from("app_settings").select("value").eq("key", "worker_mode").maybeSingle();
  if (mode?.value !== "kaggle") return null;

  const [{ count: jobs }, { count: prods }] = await Promise.all([
    db().from("render_jobs").select("id", { count: "exact", head: true }).eq("status", "queued").lt("attempts", 3),
    // v3: sessiz kanalların üretimleri de işçi ister
    db().from("productions").select("id", { count: "exact", head: true }).eq("status", "queued").neq("kind", "ambient_short").lt("attempts", 3),
  ]);
  const count = (jobs ?? 0) + (prods ?? 0);
  if (!count) return null;

  const { data: wRow } = await db().from("app_settings").select("value").eq("key", "kaggle_workers").maybeSingle();
  const workers = Math.min(4, Math.max(1, Number(wRow?.value) || 2));
  const out: string[] = [];
  let busyCount = 0;
  for (let n = 1; n <= workers; n++) {
    // Kuyrukta bekleyen iş sayısından fazla YENİ işçi açma (boştaki işçi 25 dk sonra kendini kapatır)
    if (n > 1 && n - 1 - busyCount >= count) break;
    const r = await dispatchOne(n, count);
    if (r.busy) busyCount += 1;
    out.push(`#${n}: ${r.msg}`);
  }
  return out.join(" | ");
}

async function dispatchOne(n: number, count: number): Promise<{ busy: boolean; msg: string }> {
  const { data: shapeRow } = await db().from("app_settings").select("value").eq("key", "kaggle_shape").maybeSingle();
  const shape = typeof shapeRow?.value === "string" ? shapeRow.value : "NvidiaTeslaT4";
  // "cpu": GPU kuyruğu olmadan CPU oturumu (daha yavaş ama hemen başlar)
  const cpu = shape.toLowerCase() === "cpu";
  const st = await kaggleSessionBusy(n);
  const { data: lastRun } = await db().from("app_settings").select("value").eq("key", keyOf("kaggle_run", n)).maybeSingle();
  const run = (lastRun?.value ?? {}) as { at?: string; shapeless?: boolean; shape?: string | null; err_streak?: number };
  const queuedMin = run.at ? (Date.now() - new Date(run.at).getTime()) / 60e3 : 0;
  // 45 dk'dan uzun sırada kalan oturum: GPU tipi belirtmeden bir kez yeniden gönder (Kaggle seçsin)
  const stuck = !cpu && st.status === "QUEUED" && queuedMin > 45 && !run.shapeless;
  // Kipi CPU'ya alınmışken sırada bekleyen eski GPU sürümü varsa hemen CPU sürümü gönder
  const switchToCpu = cpu && st.status === "QUEUED" && run.shape !== "cpu";
  if (st.busy && !stuck && !switchToCpu) {
    // Canlı durumu, günlüğün sonunu ve GPU kotasını kaydet (sırada mı, kurulumda mı, nerede takıldı görülebilsin)
    const logTail = await kaggleLogTail(1500, n);
    let quota: unknown = null;
    try { quota = await call("GetAcceleratorQuotaStatistics", {}); } catch (e) { quota = (e as Error).message.slice(0, 200); }
    await db().from("app_settings").upsert({
      key: keyOf("kaggle_status", n),
      value: { at: new Date().toISOString(), status: st.status, raw: st.raw ?? null, queued_min: Math.round(queuedMin), quota, log: logTail },
    });
    return { busy: true, msg: `Kaggle çalışıyor (${st.status})` };
  }
  // Önceki oturum hatayla bittiyse günlüğünü sakla (panelden/DB'den sebebi görülebilsin)
  const failed = /ERROR|3/.test(st.status);
  const prevLog = failed ? await kaggleLogTail(3000, n) : null;
  // Art arda 3 hatadan sonra 6 saat bekle: kurulum hatası varsa her yarım saatte boşuna sürüm üretmesin
  const errStreak = failed ? (run.err_streak ?? 0) + 1 : 0;
  if (errStreak > 3 && queuedMin < 360) return { busy: false, msg: `Kaggle art arda hata verdi (${errStreak - 1}); bekleniyor` };

  const res = await call<{ versionNumber?: number; error?: string; url?: string }>("SaveKernel", {
    slug: `${process.env.KAGGLE_USERNAME}/${slugOf(n)}`,
    newTitle: titleOf(n),
    text: kernelSource(),
    language: "python",
    kernelType: "script",
    isPrivate: true,
    enableGpu: !cpu,
    enableInternet: true,
    // İlk sürüm "en güncel ortam"da çalıştı; sonrakiler "orijinal ortama sabitli" gönderilip GPU'da hiç başlamadı
    dockerImagePinningType: "latest",
    // GPU tipi app_settings.kaggle_shape ile seçilebilir (ör. "NvidiaTeslaP100"); T4 kuyruğu tıkanırsa değiştirilir
    ...(cpu || stuck ? {} : { machineShape: shape }),
  });
  if (res.error) throw new Error(`Kaggle gönderimi: ${res.error}`);
  await db().from("app_settings").upsert({
    key: keyOf("kaggle_run", n),
    value: { at: new Date().toISOString(), version: res.versionNumber ?? null, queued_jobs: count, prev_status: st.status, shapeless: stuck, shape: cpu ? "cpu" : stuck ? null : shape,
      prev_failure: st.failure ?? null, prev_log: prevLog, err_streak: errStreak },
  });
  return { busy: true, msg: `Kaggle başlatıldı (sürüm ${res.versionNumber ?? "?"}, ${count} iş)` };
}

/** Uzun videonun Kaggle özel veri setini siler ("Yüklendi" / "Sil" sonrası yer açılsın). */
export async function deleteKaggleDataset(ref: string): Promise<void> {
  const [ownerSlug, datasetSlug] = ref.replace(/^kaggle:/, "").split("/");
  if (!ownerSlug || !datasetSlug) return;
  const res = await fetch("https://api.kaggle.com/v1/datasets.DatasetApiService/DeleteDataset", {
    method: "POST", cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: authHeader(), "User-Agent": "icerik-ajaniv2/1.0" },
    body: JSON.stringify({ ownerSlug, datasetSlug }),
  });
  if (!res.ok && res.status !== 404) throw new Error(`Kaggle veri seti silinemedi (${res.status}); kaggle.com/datasets/${ownerSlug}/${datasetSlug} → Settings → Delete`);
}
