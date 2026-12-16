import { AppError, ERROR_CODES } from "@fixspin/shared";

export interface PublicConfig {
  supabaseUrl: string | null;
  supabaseAnonKey: string | null;
  appUrl: string;
  region: string;
  currency: string;
  locale: string;
  timeZone: string;
  turnstileSiteKey: string | null;
  razorpayKeyId: string | null;
  configured: boolean;
}

export function getPublicConfig(): PublicConfig {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim() || null;
  const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim() || null;
  const turnstileSiteKeyValue = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY?.trim() || null;
  const razorpayKeyIdValue = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim() || null;
  const configured =
    Boolean(supabaseUrl && supabaseAnonKey) &&
    !supabaseUrl?.includes("your-project-ref") &&
    !supabaseAnonKey?.includes("your-supabase-anon-key");

  return {
    supabaseUrl,
    supabaseAnonKey,
    appUrl: process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000",
    region: (process.env.FIXSPIN_REGION?.trim() || "IN").toUpperCase(),
    currency: (process.env.FIXSPIN_CURRENCY?.trim() || "INR").toUpperCase(),
    locale: process.env.FIXSPIN_LOCALE?.trim() || "en-IN",
    timeZone: process.env.FIXSPIN_TIMEZONE?.trim() || "Asia/Kolkata",
    turnstileSiteKey:
      turnstileSiteKeyValue && !turnstileSiteKeyValue.includes("your-")
        ? turnstileSiteKeyValue
        : null,
    razorpayKeyId:
      razorpayKeyIdValue && !razorpayKeyIdValue.includes("your-") ? razorpayKeyIdValue : null,
    configured
  };
}

export function getServerSecrets() {
  if (typeof window !== "undefined") {
    throw new Error("Server secrets cannot be accessed in browser code.");
  }
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || null;
  const encryptionKeyHex = process.env.FIXSPIN_ENCRYPTION_KEY?.trim() || null;
  const encryptionKeyVersion = process.env.FIXSPIN_ENCRYPTION_KEY_VERSION?.trim() || "v1";
  const hmacKeyHex = process.env.FIXSPIN_IDENTIFIER_HMAC_KEY?.trim() || null;
  const retiredJson = process.env.FIXSPIN_ENCRYPTION_KEYS_RETIRED_JSON?.trim() || "";
  const smtpPort = Number(process.env.SMTP_PORT?.trim());

  let retiredKeys: Record<string, string> = {};
  if (retiredJson) {
    try {
      retiredKeys = JSON.parse(retiredJson) as Record<string, string>;
    } catch {
      retiredKeys = {};
    }
  }

  return {
    serviceRoleKey,
    encryptionKeyHex,
    encryptionKeyVersion,
    hmacKeyHex,
    retiredKeys,
    upstashUrl: process.env.UPSTASH_REDIS_REST_URL?.trim() || null,
    upstashToken: process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || null,
    razorpayKeySecret: readConfiguredSecret(process.env.RAZORPAY_KEY_SECRET),
    razorpayWebhookSecret: readConfiguredSecret(process.env.RAZORPAY_WEBHOOK_SECRET),
    razorpayTechnicianPlanId: readConfiguredSecret(process.env.RAZORPAY_TECHNICIAN_PRO_PLAN_ID),
    razorpayBusinessPlanId: readConfiguredSecret(process.env.RAZORPAY_REPAIR_BUSINESS_PLAN_ID),
    smtpHost: process.env.SMTP_HOST?.trim() || null,
    smtpPort: Number.isInteger(smtpPort) && smtpPort > 0 && smtpPort <= 65535 ? smtpPort : null,
    smtpUser: process.env.SMTP_USER?.trim() || null,
    smtpPass: process.env.SMTP_PASS?.trim() || null,
    emailFrom: process.env.EMAIL_FROM?.trim() || "noreply@fixspin.example"
  };
}

function readConfiguredSecret(value: string | undefined): string | null {
  const normalized = value?.trim();
  return normalized && !normalized.includes("your-") ? normalized : null;
}

export function requireCryptoConfig(): {
  encryptionKeyHex: string;
  encryptionKeyVersion: string;
  hmacKeyHex: string;
  retiredKeys: Record<string, string>;
} {
  const s = getServerSecrets();
  if (!s.encryptionKeyHex || !s.hmacKeyHex) {
    throw new AppError(
      ERROR_CODES.SETUP_REQUIRED,
      "Identifier encryption keys are not configured on the server.",
      503
    );
  }
  return {
    encryptionKeyHex: s.encryptionKeyHex,
    encryptionKeyVersion: s.encryptionKeyVersion,
    hmacKeyHex: s.hmacKeyHex,
    retiredKeys: s.retiredKeys
  };
}
