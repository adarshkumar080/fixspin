import type { Metadata } from "next";
import "./globals.css";
import { MESSAGES_EN } from "@fixspin/shared";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SiteHeader } from "@/components/site-header";
import { SiteFooter } from "@/components/site-footer";

export const metadata: Metadata = {
  title: `${MESSAGES_EN.brandName} — Digital Device Identity & Repair Passport`,
  description: MESSAGES_EN.tagline
};

export default async function RootLayout({
  children
}: Readonly<{
  children: React.ReactNode;
}>) {
  let userEmail: string | null = null;
  let userRole: string | null = null;

  const supabase = await getSupabaseServerClient();
  if (supabase) {
    const {
      data: { user }
    } = await supabase.auth.getUser();
    if (user) {
      userEmail = user.email ?? "Signed in";
      const { data: profile } = await supabase
        .from("profiles")
        .select("role")
        .eq("id", user.id)
        .maybeSingle();
      userRole = (profile?.role as string | undefined) ?? null;
    }
  }

  return (
    <html lang="en-IN">
      <body className="flex min-h-screen flex-col antialiased">
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-teal-700 focus:px-3 focus:py-2 focus:text-white"
        >
          Skip to main content
        </a>
        <SiteHeader userEmail={userEmail} userRole={userRole} />
        <main id="main-content" className="mx-auto w-full max-w-5xl flex-1 px-4 py-8">
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}
