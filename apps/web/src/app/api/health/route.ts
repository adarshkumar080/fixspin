import { NextResponse } from "next/server";
import { getPublicConfig } from "@/lib/env";

export async function GET() {
  const cfg = getPublicConfig();
  return NextResponse.json({
    ok: true,
    service: "fixspin-web",
    configured: cfg.configured,
    region: cfg.region,
    currency: cfg.currency,
    timestampUtc: new Date().toISOString()
  });
}
