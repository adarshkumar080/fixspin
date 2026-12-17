import { NextResponse } from "next/server";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";

export async function GET() {
  const cfg = getPublicConfig();
  return NextResponse.json({
    ok: true,
    service: "fixspin-web",
    database: "mongodb",
    configured: isMongoConfigured(),
    region: cfg.region,
    currency: cfg.currency,
    timestampUtc: new Date().toISOString()
  });
}
