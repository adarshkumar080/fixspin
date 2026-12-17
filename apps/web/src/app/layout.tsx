import type { Metadata, Viewport } from "next";
import "./globals.css";
import { MESSAGES_EN } from "@fixspin/shared";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: `${MESSAGES_EN.brandName} — Digital Device Identity & Repair Passport`,
  description: MESSAGES_EN.tagline,
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: MESSAGES_EN.brandName
  }
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  themeColor: "#0f766e"
};

export default async function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  const { actor } = await getOptionalAuthenticatedActor();

  return (
    <html lang="en-IN">
      <body className="flex min-h-screen flex-col antialiased">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-teal-700 focus:px-3 focus:py-2 focus:text-white"
        >
          Skip to main content
        </a>
        <SiteHeader
          userEmail={actor?.email ?? null}
          userRole={actor?.role ?? null}
        />
        <main id="main-content" className="mx-auto w-full max-w-5xl flex-1 px-4 py-8 pb-24 md:pb-8">
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
