import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import type { Db } from "mongodb";
import type { UserRole } from "@fixspin/shared";
import { getServerSecrets } from "@/lib/env";

export const SESSION_COOKIE_NAME = "fixspin_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const fallbackProcessSecret = randomBytes(32).toString("hex");

function getSessionSecret(): Buffer {
  const s = getServerSecrets();
  const raw = s.sessionSecret || s.hmacKeyHex || fallbackProcessSecret;
  return Buffer.from(raw, "utf8");
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  const parts = storedHash.split(":");
  if (parts.length !== 2) return false;
  const [salt, hashHex] = parts;
  if (!salt || !hashHex) return false;
  try {
    const derived = scryptSync(password, salt, 64);
    const expected = Buffer.from(hashHex, "hex");
    if (derived.length !== expected.length) return false;
    return timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

export function hashSessionToken(token: string): string {
  return createHmac("sha256", getSessionSecret())
    .update(`session:${token.trim()}`)
    .digest("hex");
}

export interface UserDoc {
  _id: string;
  id: string;
  email: string;
  emailNormalized: string;
  passwordHash: string;
  role: UserRole;
  displayName: string;
  phoneMasked: string | null;
  preferredLocale: string;
  preferredTimezone: string;
  isAnonymized: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export async function createUserSession(
  db: Db,
  userId: string
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString("base64url");
  const tokenHash = hashSessionToken(token);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  const id = randomUUID();

  await db.collection("sessions").insertOne({
    _id: id as unknown as never,
    id,
    userId,
    tokenHash,
    expiresAt,
    createdAt: now
  });

  return { token, expiresAt };
}

export async function setSessionCookie(token: string, expiresAt: Date): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    expires: expiresAt
  });
}

export async function clearSessionCookie(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(SESSION_COOKIE_NAME);
}

export async function extractSessionToken(req?: Request): Promise<string | null> {
  const authHeader = req?.headers.get("authorization")?.trim();
  if (authHeader && /^Bearer\s+/i.test(authHeader)) {
    const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (bearer) return bearer;
  }
  const cookieStore = await cookies();
  return cookieStore.get(SESSION_COOKIE_NAME)?.value?.trim() || null;
}

export async function getUserFromSessionToken(
  db: Db,
  rawToken: string | null
): Promise<UserDoc | null> {
  if (!rawToken) return null;
  const tokenHash = hashSessionToken(rawToken);
  const now = new Date();
  const session = await db.collection<{ userId: string; expiresAt: Date }>("sessions").findOne({
    tokenHash,
    expiresAt: { $gt: now }
  });
  if (!session) return null;

  const user = await db.collection<UserDoc>("users").findOne({
    id: session.userId,
    isAnonymized: { $ne: true }
  });
  return user ?? null;
}

export async function revokeSessionToken(db: Db, rawToken: string | null): Promise<void> {
  if (!rawToken) return;
  const tokenHash = hashSessionToken(rawToken);
  await db.collection("sessions").deleteOne({ tokenHash });
}
