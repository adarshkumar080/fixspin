"use client";

import { createBrowserClient } from "@supabase/ssr";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getPublicConfig } from "@/lib/env";

let cachedClient: SupabaseClient | null = null;

export function getSupabaseBrowserClient(): SupabaseClient | null {
  const cfg = getPublicConfig();
  if (!cfg.configured || !cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    return null;
  }
  if (!cachedClient) {
    cachedClient = createBrowserClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  }
  return cachedClient;
}
