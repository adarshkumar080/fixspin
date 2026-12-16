import { createServerClient, type CookieOptions } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import { getPublicConfig } from "@/lib/env";

export async function getSupabaseServerClient(): Promise<SupabaseClient | null> {
  const cfg = getPublicConfig();
  if (!cfg.configured || !cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    return null;
  }
  const cookieStore = await cookies();
  return createServerClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet: Array<{ name: string; value: string; options: CookieOptions }>) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component where setting cookies is ignored.
        }
      }
    }
  });
}
