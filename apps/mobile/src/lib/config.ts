export function getMobileConfig() {
  const supabaseUrl = process.env.EXPO_PUBLIC_SUPABASE_URL?.trim() || null;
  const supabaseAnonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY?.trim() || null;
  const apiBaseUrl = process.env.EXPO_PUBLIC_API_URL?.trim() || "http://localhost:3000";

  const configured =
    Boolean(supabaseUrl && supabaseAnonKey) &&
    !supabaseUrl?.includes("your-project-ref");

  return {
    supabaseUrl,
    supabaseAnonKey,
    apiBaseUrl,
    appUrl: process.env.EXPO_PUBLIC_APP_URL?.trim() || "http://localhost:3000",
    turnstileSiteKey:
      process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY?.trim() &&
      !process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY.includes("your-")
        ? process.env.EXPO_PUBLIC_TURNSTILE_SITE_KEY.trim()
        : null,
    locale: process.env.EXPO_PUBLIC_LOCALE?.trim() || "en-IN",
    timeZone: process.env.EXPO_PUBLIC_TIMEZONE?.trim() || "Asia/Kolkata",
    configured
  };
}
