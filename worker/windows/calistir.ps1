# İçerik Ajanı — worker'ı çalıştırır (kuyruğa 2 dk'da bir bakar). Pencereyi kapatınca durur.
$Root = Split-Path -Parent $PSScriptRoot
$Node = Join-Path $Root "tools\node\node.exe"
$env:Path = "$(Join-Path $Root 'tools\node');$env:Path"
$Host.UI.RawUI.WindowTitle = "Icerik Ajani Worker"
Set-Location $Root
# Türkçe karakterli kullanıcı adında %TEMP% kısa yol (ZLEM~1) olur; geçici dosyaları burada tut
$Tmp = Join-Path $Root "tools\_tmp"
New-Item -ItemType Directory -Force $Tmp | Out-Null
$env:TEMP = $Tmp; $env:TMP = $Tmp
if (-not (Test-Path (Join-Path $Root ".env"))) {
  Write-Host "Önce kurulum.cmd çalıştırılmalı (.env yok)." -ForegroundColor Red
  Read-Host "Enter"; exit 1
}
# Uyku modu worker'ı durdurur: çalışırken bilgisayarın uyumasını engelle (yalnızca bu pencere açıkken)
Add-Type -Namespace W -Name P -MemberDefinition '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint f);' -ErrorAction SilentlyContinue
[W.P]::SetThreadExecutionState(0x80000001) | Out-Null   # ES_CONTINUOUS | ES_SYSTEM_REQUIRED
Write-Host "İçerik Ajanı Worker çalışıyor. Seslendirme ve video işleri otomatik yapılır." -ForegroundColor Green
Write-Host "Günlük: $(Join-Path $Root 'worker.log')`n"
# Günlüğü node kendisi yazar. Eskiden çıktı PowerShell boru hattından (Tee-Object) geçiyordu; ses modelinin
# ilerleme çubukları yüzünden PowerShell işlemciyi %90+ yiyordu. Artık boru hattı yok.
$Log = Join-Path $Root "worker.log"
$env:WORKER_LOG = $Log
while ($true) {
  if ((Test-Path $Log) -and ((Get-Item $Log).Length -gt 5MB)) { Move-Item $Log (Join-Path $Root "worker.old.log") -Force }
  & $Node --env-file="$(Join-Path $Root '.env')" (Join-Path $Root "render.mjs") --loop
  if ($LASTEXITCODE -eq 3) { Write-Host "Başka bir worker penceresi zaten açık; bu pencere kapanıyor." -ForegroundColor Yellow; Start-Sleep -Seconds 5; exit }
  Write-Host "Worker durdu; 30 sn sonra yeniden başlatılıyor..." -ForegroundColor Yellow
  Start-Sleep -Seconds 30
}
