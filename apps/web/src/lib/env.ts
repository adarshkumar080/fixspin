import { AppError, ERROR_CODES } from "@fixspin/shared";

export interface PublicConfig {
  appUrl: string;
  region: string;
  currency: string;
  locale: string;
  timeZone: string;
  razorpayKeyId: string | null;
}

export function getPublicConfig(): PublicConfig {
  const razorpayKeyIdValue = process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID?.trim() || null;
  return {
    appUrl: process.env.NEXT_PUBLIC_APP_URL?.trim() || "http://localhost:3000",
    region: (process.env.FIXSPIN_REGION?.trim() || "IN").toUpperCase(),
    currency: (process.env.FIXSPIN_CURRENCY?.trim() || "INR").toUpperCase(),
    locale: process.env.FIXSPIN_LOCALE?.trim() || "en-IN",
    timeZone: process.env.FIXSPIN_TIMEZONE?.trim() || "Asia/Kolkata",
    razorpayKeyId:
      razorpayKeyIdValue && !razorpayKeyIdValue.includes("your-") ? razorpayKeyIdValue : null
  };
}

export function getServerSecrets() {
  if (typeof window !== "undefined") {
    throw new Error("Server secrets cannot be accessed in browser code.");
  }
  const mongodbUri = process.env.MONGODB_URI?.trim() || null;
  const mongodbDbName = process.env.MONGODB_DB_NAME?.trim() || "fixspin";
  const sessionSecret = process.env.FIXSPIN_SESSION_SECRET?.trim() || null;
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
    mongodbUri,
    mongodbDbName,
    sessionSecret,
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

export function isMongoConfigured(): boolean {
  if (typeof window !== "undefined") return false;
  const uri = process.env.MONGODB_URI?.trim() || "";
  if (!uri) return false;
  if (
    uri.includes("<db_password>") ||
    uri.includes("<password>") ||
    uri.includes("your-")
  ) {
    return false;
  }
  return uri.startsWith("mongodb://") || uri.startsWith("mongodb+srv://");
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
