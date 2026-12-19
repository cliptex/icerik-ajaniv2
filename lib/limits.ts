import "server-only";
import { db } from "./supabase";

export const DEFAULT_MAX_CHANNELS = 2;

/** Kanal hakkı ve kullanılan kanal sayısı. */
export async function channelLimit(): Promise<{ max: number; used: number }> {
  const [{ data }, { count }] = await Promise.all([
    db().from("app_settings").select("value").eq("key", "max_channels").maybeSingle(),
    db().from("channels").select("id", { count: "exact", head: true }),
  ]);
  const max = Number(data?.value ?? DEFAULT_MAX_CHANNELS);
  return { max: Number.isFinite(max) && max > 0 ? max : DEFAULT_MAX_CHANNELS, used: count ?? 0 };
}
