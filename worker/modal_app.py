"""
İçerik Ajanı işçisi — Modal (modal.com) üzerinde.

Akış: Vercel otomatik pilotu kuyrukta iş görünce `trigger` web uç noktasını çağırır → `work` kapsayıcısı açılır,
`node render.mjs --loop` kuyruğu boşaltır, 3 dk boş kalınca kendini kapatır (dakika başı ücret ödenmesin).

Kurulum (bir kez):
  1) modal.com → Secrets → "icerik-ajani" adlı Custom secret: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY,
     PEXELS_API_KEY, PIXABAY_API_KEY, FREESOUND_API_KEY, KAGGLE_USERNAME, KAGGLE_KEY, GOOGLE_CLIENT_ID,
     GOOGLE_CLIENT_SECRET, MODAL_TRIGGER_SECRET (rastgele uzun bir değer; Vercel'deki ile aynı)
  2) GitHub secrets: MODAL_TOKEN_ID, MODAL_TOKEN_SECRET → her push'ta .github/workflows/modal-deploy.yml dağıtır
  3) Vercel env: MODAL_TRIGGER_URL (dağıtım çıktısındaki trigger adresi), MODAL_TRIGGER_SECRET
"""
from pathlib import Path

import modal

HERE = Path(__file__).parent
app = modal.App("icerik-ajani-worker")
secret = modal.Secret.from_name("icerik-ajani")

image = (
    modal.Image.debian_slim(python_version="3.13")
    # ffmpeg (libass + harfbuzz: Arapça metin), Blender'ın başsız çizimi için X/GL kütüphaneleri, git, curl
    .apt_install("ffmpeg", "git", "curl", "ca-certificates", "fonts-dejavu-core", "xz-utils",
                 "libxrender1", "libxi6", "libxkbcommon0", "libsm6", "libgl1", "libegl1", "libxxf86vm1", "libxfixes3", "libgomp1")
    .run_commands(
        "curl -fsSL https://nodejs.org/dist/v22.12.0/node-v22.12.0-linux-x64.tar.xz -o /tmp/node.tar.xz",
        "tar -xJf /tmp/node.tar.xz -C /usr/local --strip-components=1 && rm /tmp/node.tar.xz && node --version",
    )
    .pip_install("numpy", "soundfile", "bpy==5.3.1", "kaggle", "fastapi[standard]")
    .add_local_dir(HERE, "/app/worker", copy=True,
                   ignore=["node_modules", "__pycache__", "windows", "*.lock", ".env*", "requirements-windows.txt"])
    .run_commands("cd /app/worker && npm install --omit=dev --no-audit --no-fund")
)


@app.function(image=image, secrets=[secret], cpu=4.0, memory=8192, timeout=3 * 3600, max_containers=2)
def work():
    import os
    import subprocess

    env = {**os.environ, "ON_MODAL": "1", "SYS_PYTHON": "python3", "PYTHON": "python3",
           "TIME_BUDGET_MIN": "170", "IDLE_EXIT_MIN": os.environ.get("IDLE_EXIT_MIN", "3")}
    r = subprocess.run(["node", "/app/worker/render.mjs", "--loop"], cwd="/app/worker", env=env)
    print("işçi çıktı, kod:", r.returncode)


@app.function(image=modal.Image.debian_slim(python_version="3.13").pip_install("fastapi[standard]"), secrets=[secret])
@modal.fastapi_endpoint(method="POST")
def trigger(body: dict):
    """Vercel çağırır: {"secret": MODAL_TRIGGER_SECRET, "workers": 1|2}"""
    import hmac
    import os

    from fastapi import HTTPException

    want = os.environ.get("MODAL_TRIGGER_SECRET", "")
    got = str((body or {}).get("secret", ""))
    if not want or not hmac.compare_digest(got, want):
        raise HTTPException(status_code=401, detail="yetkisiz")
    n = max(1, min(2, int((body or {}).get("workers", 1))))
    for _ in range(n):
        work.spawn()
    return {"ok": True, "spawned": n}
