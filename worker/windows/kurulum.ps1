# İçerik Ajanı — Windows worker kurulumu (yönetici izni gerekmez)
# Kurar: Node.js (taşınabilir), ffmpeg (taşınabilir), uv + Python 3.11, ses modeli paketleri.
# Çalıştırma: worker\windows klasöründe "kurulum.cmd" dosyasına çift tıkla.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # indirmeleri hızlandırır
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

$Root  = Split-Path -Parent $PSScriptRoot          # worker klasörü
$Tools = Join-Path $Root "tools"
New-Item -ItemType Directory -Force $Tools | Out-Null
# Kullanıcı adında Türkçe harf olunca %TEMP% kısa yol (C:\Users\ZLEM~1) döner ve PowerShell 5.1
# onu bulamaz. Geçici dosyaları worker klasörünün içinde tut (uv/pip de bunu kullanır).
$Tmp = Join-Path $Tools "_tmp"
New-Item -ItemType Directory -Force $Tmp | Out-Null
$env:TEMP = $Tmp; $env:TMP = $Tmp
$Log = Join-Path $Root "kurulum.log"
try { Start-Transcript -Path $Log -Append -ErrorAction Stop | Out-Null }
catch {
  # Eski bir kurulum penceresi açık kalıp log'u kilitlediyse ayrı dosyaya yaz
  $Log = Join-Path $Root ("kurulum-" + (Get-Date -Format "HHmmss") + ".log")
  Start-Transcript -Path $Log | Out-Null
}

function Step($m) { Write-Host "`n==> $m" -ForegroundColor Cyan }
function Ok($m)   { Write-Host "    ✓ $m" -ForegroundColor Green }

try {
  # ── 1) Node.js (taşınabilir) ─────────────────────────────────────────
  Step "Node.js"
  $NodeDir = Join-Path $Tools "node"
  if (-not (Test-Path (Join-Path $NodeDir "node.exe"))) {
    $lts = (Invoke-RestMethod "https://nodejs.org/dist/index.json") | Where-Object { $_.lts -and [int]($_.version.TrimStart("v").Split(".")[0]) -ge 22 } | Select-Object -First 1
    $name = "node-$($lts.version)-win-x64"
    $zip = Join-Path $Tmp "$name.zip"
    Write-Host "    indiriliyor: $name"
    Invoke-WebRequest "https://nodejs.org/dist/$($lts.version)/$name.zip" -OutFile $zip
    $extracted = Join-Path $Tools $name
    if (Test-Path $extracted) { Remove-Item $extracted -Recurse -Force }
    Expand-Archive $zip -DestinationPath $Tools -Force
    if (Test-Path $NodeDir) { Remove-Item $NodeDir -Recurse -Force }
    Rename-Item (Join-Path $Tools $name) "node"
    Remove-Item $zip -Force
  }
  $env:Path = "$NodeDir;$env:Path"
  Ok ("node " + (& (Join-Path $NodeDir "node.exe") --version))

  # ── 2) ffmpeg (taşınabilir, gyan.dev essentials: libass + freetype dahil) ─
  Step "ffmpeg"
  $FfDir = Join-Path $Tools "ffmpeg"
  $FfExe = Join-Path $FfDir "bin\ffmpeg.exe"
  if (-not (Test-Path $FfExe)) {
    $zip = Join-Path $Tmp "ffmpeg-essentials.zip"
    Write-Host "    indiriliyor (~100 MB)"
    Invoke-WebRequest "https://www.gyan.dev/ffmpeg/builds/ffmpeg-release-essentials.zip" -OutFile $zip
    $tmp = Join-Path $Tmp "ffmpeg-extract"
    if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
    Expand-Archive $zip -DestinationPath $tmp -Force
    $inner = Get-ChildItem $tmp -Directory | Select-Object -First 1
    if (Test-Path $FfDir) { Remove-Item $FfDir -Recurse -Force }
    Move-Item $inner.FullName $FfDir
    Remove-Item $zip, $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
  Ok ((& $FfExe -hide_banner -version | Select-Object -First 1))

  # ── 3) uv + Python 3.11 + ses modeli paketleri ──────────────────────
  Step "Python ortamı (uv)"
  $Uv = (Get-Command uv -ErrorAction SilentlyContinue).Source
  if (-not $Uv) {
    $Uv = Join-Path $env:USERPROFILE ".local\bin\uv.exe"
    if (-not (Test-Path $Uv)) {
      Write-Host "    uv kuruluyor"
      powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://astral.sh/uv/install.ps1 | iex" | Out-Host
    }
  }
  if (-not (Test-Path $Uv)) { throw "uv kurulamadı" }
  $Venv = Join-Path $Root ".venv"
  $Py = Join-Path $Venv "Scripts\python.exe"
  # uv önbelleği ve indirmeleri worker klasöründe; hardlink yerine kopya (OneDrive/farklı sürücü sorunlarını önler)
  $env:UV_CACHE_DIR = Join-Path $Tools "uv-cache"
  $env:UV_PYTHON_INSTALL_DIR = Join-Path $Tools "python"
  $env:UV_LINK_MODE = "copy"
  $env:UV_HTTP_TIMEOUT = "300"
  $UvLog = Join-Path $Root "uv.log"
  function RunUv([string[]]$UvArgs) {
    # Çıktıyı dosyaya al (PowerShell 5.1'de native stderr transcript'e düşmüyor)
    $q = $UvArgs | ForEach-Object { if ($_ -match '\s') { '"' + $_ + '"' } else { $_ } }
    $p = Start-Process -FilePath $Uv -ArgumentList $q -NoNewWindow -Wait -PassThru `
      -RedirectStandardOutput "$UvLog.out" -RedirectStandardError "$UvLog.err"
    Get-Content "$UvLog.out", "$UvLog.err" -ErrorAction SilentlyContinue | Add-Content $UvLog
    Get-Content "$UvLog.err" -Tail 15 -ErrorAction SilentlyContinue | Out-Host
    return $p.ExitCode
  }
  if (Test-Path $UvLog) { Remove-Item $UvLog -Force }
  if (-not (Test-Path $Py)) {
    if ((RunUv @("venv", $Venv, "--python", "3.11")) -ne 0) { throw "Python 3.11 ortamı kurulamadı (ayrıntı: uv.log)" }
  }
  Write-Host "    ses modeli paketleri kuruluyor (~1.5 GB, ilk seferde 5-15 dk sürebilir)"
  $ok = $false
  for ($i = 1; $i -le 3 -and -not $ok; $i++) {
    if ($i -gt 1) { Write-Host "    tekrar deneniyor ($i/3)..." -ForegroundColor Yellow; Start-Sleep -Seconds 10 }
    $ok = ((RunUv @("pip", "install", "--python", $Py, "-r", (Join-Path $Root "requirements-windows.txt"))) -eq 0)
  }
  if (-not $ok) { throw "Python paketleri kurulamadı (ayrıntı: uv.log)" }
  & $Py -c "import torch, soundfile, chatterbox; print('torch', torch.__version__)"
  if ($LASTEXITCODE -ne 0) { throw "Python paket doğrulaması başarısız" }
  Ok "Python paketleri hazır"

  # ── 4) Node paketleri ────────────────────────────────────────────────
  Step "Node paketleri"
  Push-Location $Root
  & (Join-Path $NodeDir "npm.cmd") ci --no-audit --no-fund | Out-Host
  Pop-Location
  if ($LASTEXITCODE -ne 0) { throw "npm ci başarısız" }
  Ok "Node paketleri hazır"

  # ── 5) Ayar dosyası (.env) ───────────────────────────────────────────
  Step "Ayarlar (.env)"
  $EnvFile = Join-Path $Root ".env"
  $existing = @{}
  if (Test-Path $EnvFile) {
    Get-Content $EnvFile | ForEach-Object { if ($_ -match "^\s*([A-Z_]+)=(.*)$") { $existing[$Matches[1]] = $Matches[2] } }
  }
  $SupaUrl = $existing["SUPABASE_URL"]
  if (-not $SupaUrl) { $SupaUrl = (Read-Host "    Supabase proje adresi (https://xxxx.supabase.co)").Trim().TrimEnd("/") }
  $Key = $existing["SUPABASE_SERVICE_ROLE_KEY"]
  while ($true) {
    if (-not $Key) {
      Write-Host ""
      Write-Host "    Supabase secret key gerekli (Vercel'e girdiğin sb_secret_... anahtarı)." -ForegroundColor Yellow
      Write-Host "    Bulmak için: supabase.com/dashboard → icerik-ajaniv2 → Project Settings → API Keys → Secret keys"
      $sec = Read-Host "    Anahtarı yapıştır (yazdığın görünmez) ve Enter'a bas" -AsSecureString
      $Key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($sec))
      $Key = ($Key -replace '\s', '').Trim('"', "'")   # yapıştırmada gelen boşluk/satır sonu/tırnak
    }
    try {
      # Supabase, User-Agent'ı tarayıcıya benzeyen isteklerde sb_secret_ anahtarını reddeder;
      # PowerShell varsayılanı "Mozilla/5.0 ..." olduğu için açık bir UA gönder.
      $h = @{ apikey = $Key }
      if ($Key -like "eyJ*") { $h["Authorization"] = "Bearer $Key" }   # eski service_role (JWT) anahtarı
      Invoke-RestMethod "$SupaUrl/rest/v1/channels?select=id&limit=1" -Headers $h -UserAgent "icerik-ajaniv2-worker/1.0" | Out-Null
      Ok "Supabase anahtarı doğrulandı"
      break
    } catch {
      $code = $null; try { $code = [int]$_.Exception.Response.StatusCode } catch {}
      $hint = if ($Key -like "sb_publishable_*") { " (bu publishable anahtar; Secret keys bölümündeki sb_secret_ anahtarı lazım)" } elseif ($code) { " (HTTP $code)" } else { " ($($_.Exception.Message))" }
      Write-Host "    ✗ Anahtar çalışmadı$hint — tekrar dene." -ForegroundColor Red
      $Key = $null
    }
  }
  $Pixabay = $existing["PIXABAY_API_KEY"]
  if (-not $Pixabay) {
    $Pixabay = Read-Host "    (Opsiyonel) Pixabay API anahtarı — stok video için; yoksa Enter"
  }
  $lines = @(
    "SUPABASE_URL=$SupaUrl",
    "SUPABASE_SERVICE_ROLE_KEY=$Key",
    "PIXABAY_API_KEY=$Pixabay",
    "FFMPEG=$FfExe",
    "FFPROBE=$(Join-Path $FfDir 'bin\ffprobe.exe')",
    "PYTHON=$Py",
    "HF_HOME=$(Join-Path $Root '.hf')",
    "MAX_UPLOAD_MB=48",
    "WORKER_INTERVAL_SEC=120"
  )
  [IO.File]::WriteAllLines($EnvFile, $lines)
  Ok ".env yazıldı"

  # ── 6) Bilgisayar açılınca otomatik başlat ───────────────────────────
  Step "Otomatik başlatma"
  $Startup = [Environment]::GetFolderPath("Startup")
  $Lnk = Join-Path $Startup "Icerik Ajani Worker.lnk"
  $ws = New-Object -ComObject WScript.Shell
  $sc = $ws.CreateShortcut($Lnk)
  $sc.TargetPath = "powershell.exe"
  $sc.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Minimized -File `"$(Join-Path $PSScriptRoot 'calistir.ps1')`""
  $sc.WorkingDirectory = $Root
  $sc.WindowStyle = 7
  $sc.Save()
  Copy-Item $Lnk (Join-Path ([Environment]::GetFolderPath("Desktop")) "Icerik Ajani Worker.lnk") -Force
  Ok "Başlangıca ve masaüstüne kısayol eklendi"

  Write-Host "`n✅ Kurulum tamam. Worker şimdi başlatılıyor..." -ForegroundColor Green
  Start-Process powershell.exe -ArgumentList "-NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $PSScriptRoot 'calistir.ps1')`"" -WorkingDirectory $Root
}
catch {
  Write-Host "`n✗ HATA: $($_.Exception.Message)" -ForegroundColor Red
  Write-Host "  Ayrıntılar: $Log"
}
finally {
  Stop-Transcript | Out-Null
  Read-Host "`nKapatmak için Enter'a bas"
}
