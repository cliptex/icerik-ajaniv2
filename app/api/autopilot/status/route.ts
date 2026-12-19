import { NextResponse } from "next/server";
import { getState } from "@/lib/autopilot";
import { handle } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = handle(async () => NextResponse.json({ ok: true, ...(await getState()) }));
