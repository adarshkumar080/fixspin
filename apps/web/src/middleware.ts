import { NextResponse, type NextRequest } from "next/server";
import { isMongoConfigured } from "@/lib/env";

const SESSION_COOKIE_NAME = "fixspin_session";

const PROTECTED_PREFIXES = [
  "/dashboard",
  "/devices",
  "/shop",
  "/repairs",
  "/transfers",
  "/notifications",
  "/admin",
  "/settings"
];

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  const isProtected = PROTECTED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`)
  );

  // If MongoDB is not configured yet, allow rendering pages so they show honest "Setup required" state
  if (!isMongoConfigured()) {
    return NextResponse.next();
  }

  const sessionCookie = request.cookies.get(SESSION_COOKIE_NAME)?.value?.trim();
  if (isProtected && !sessionCookie) {
    const loginUrl = new URL("/login", request.url);
    loginUrl.searchParams.set("next", pathname);
    return NextResponse.redirect(loginUrl);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)"
  ]
};
