import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { AppError, ERROR_CODES } from "@fixspin/shared";
import { getPublicConfig, getServerSecrets } from "@/lib/env";

export function getSupabaseAdminClient(): SupabaseClient {
  if (typeof window !== "undefined") {
    throw new Error("Service-role client must never be imported in browser code.");
  }
  const cfg = getPublicConfig();
  const secrets = getServerSecrets();
  if (!cfg.configured || !cfg.supabaseUrl || !secrets.serviceRoleKey) {
    throw new AppError(
      ERROR_CODES.SETUP_REQUIRED,
      "Supabase service-role credentials are not configured.",
      503
    );
  }
  return createClient(cfg.supabaseUrl, secrets.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false
    }
  });
}
