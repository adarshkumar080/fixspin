import { NextResponse } from "next/server";
import { isMongoConfigured } from "@/lib/env";
import { getDb } from "@/lib/db/mongo";
import { clearSessionCookie, extractSessionToken, revokeSessionToken } from "@/lib/auth/session";

export async function POST(req: Request) {
  if (isMongoConfigured()) {
    try {
      const db = await getDb();
      const token = await extractSessionToken(req);
      await revokeSessionToken(db, token);
    } catch {
      // Clear cookie even if DB is temporarily unavailable
    }
  }
  await clearSessionCookie();
  const url = new URL(req.url);
  return NextResponse.redirect(new URL("/login", url.origin));
}
