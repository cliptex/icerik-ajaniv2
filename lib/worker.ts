import "server-only";

/** Render worker'ını (GitHub Actions) hemen tetikler; token yoksa cron'u bekler. */
export async function kickWorker(): Promise<boolean> {
  // Modal işçisi: iş eklenir eklenmez başlat (cron turunu beklemesin)
  const { dispatchModalIfNeeded, modalConfigured } = await import("./modal");
  if (modalConfigured()) {
    try { return Boolean(await dispatchModalIfNeeded()); } catch (e) { console.error("Modal tetikleme:", (e as Error).message); return false; }
  }
  const token = process.env.GITHUB_DISPATCH_TOKEN;
  const repo = process.env.GITHUB_REPO; // ör. cliptex/icerik-ajaniv2
  if (!token || !repo) return false;
  const res = await fetch(`https://api.github.com/repos/${repo}/actions/workflows/worker.yml/dispatches`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    },
    body: JSON.stringify({ ref: process.env.GITHUB_REF_NAME || "main" }),
  });
  return res.ok;
}
