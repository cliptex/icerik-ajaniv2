import { NextResponse } from "next/server";
import type { z, ZodTypeAny } from "zod";
import { db } from "./supabase";
import type { Channel, FullScript, Short, Topic } from "./types";

export function fail(message: string, status = 400) {
  return NextResponse.json({ ok: false, error: message }, { status });
}

export async function getChannel(id: string): Promise<Channel> {
  const { data, error } = await db().from("channels").select("*").eq("id", id).single();
  if (error || !data) throw new HttpError("Kanal bulunamadı", 404);
  return data as Channel;
}

export async function getTopic(id: string): Promise<Topic> {
  const { data, error } = await db().from("topics").select("*").eq("id", id).single();
  if (error || !data) throw new HttpError("Konu bulunamadı", 404);
  return data as Topic;
}

export class HttpError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** Route handler sarmalayıcı: hataları JSON'a çevirir. */
export function handle(fn: (req: Request) => Promise<Response>) {
  return async (req: Request) => {
    try {
      return await fn(req);
    } catch (e) {
      const err = e as Error & { status?: number };
      console.error(err);
      return fail(err.message, err instanceof HttpError ? err.status : 500);
    }
  };
}

export async function getScript(id: string): Promise<FullScript> {
  const { data, error } = await db().from("scripts").select("*").eq("id", id).single();
  if (error || !data) throw new HttpError("Senaryo bulunamadı", 404);
  return data as FullScript;
}

export async function getShort(id: string): Promise<Short> {
  const { data, error } = await db().from("shorts").select("*").eq("id", id).single();
  if (error || !data) throw new HttpError("Short bulunamadı", 404);
  return data as Short;
}

export async function readJson<S extends ZodTypeAny>(req: Request, schema: S): Promise<z.infer<S>> {
  const body = await req.json().catch(() => ({}));
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new HttpError(parsed.error.message);
  return parsed.data;
}
