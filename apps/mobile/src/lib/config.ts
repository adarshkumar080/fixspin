export function getMobileConfig() {
  const apiBaseUrl = process.env.EXPO_PUBLIC_API_URL?.trim() || "http://localhost:3000";

  return {
    apiBaseUrl,
    appUrl: process.env.EXPO_PUBLIC_APP_URL?.trim() || "http://localhost:3000",
    locale: process.env.EXPO_PUBLIC_LOCALE?.trim() || "en-IN",
    timeZone: process.env.EXPO_PUBLIC_TIMEZONE?.trim() || "Asia/Kolkata",
    configured: Boolean(apiBaseUrl)
  };
}
