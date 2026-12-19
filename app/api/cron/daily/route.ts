import { GET as advance } from "../advance/route";

export const runtime = "nodejs";
export const maxDuration = 300;
export const dynamic = "force-dynamic";
export const fetchCache = "force-no-store";

// Vercel Cron (günde 1, Hobby sınırı) — otomatik pilotu ilerletir
export const GET = advance;
