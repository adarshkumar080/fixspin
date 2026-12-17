import type { DeviceCategory, DeviceStatus, RepairStatus, VerificationState } from "./schemas.js";

export const MESSAGES_EN = {
  brandName: "FixSpin",
  tagline: "Every device. One identity. Every repair recorded.",
  disclaimer:
    "FixSpin is an independent record and workflow platform. It is NOT a government registry, manufacturer database, diagnostic tool, or guarantee of legal ownership, authenticity, or device condition.",
  notFoundOrDenied: "Not found or access not granted.",
  setupRequired: "Setup required",
  comingSoon: "Coming soon",
  deletedUser: "Deleted user"
} as const;

export const CATEGORY_LABELS: Record<DeviceCategory, string> = {
  smartphone: "Smartphone",
  laptop: "Laptop",
  desktop_pc: "PC / Desktop",
  tablet: "Tablet",
  smartwatch: "Smartwatch",
  television: "Television",
  washing_machine: "Washing Machine",
  appliance: "Appliance",
  other: "Other"
};

export const DEVICE_STATUS_LABELS: Record<DeviceStatus, string> = {
  active: "Active",
  transferred: "Transferred",
  disputed: "Disputed",
  archived: "Archived"
};

export const VERIFICATION_LABELS: Record<VerificationState, string> = {
  owner_declared: "Owner declared",
  evidence_supported: "Evidence supported",
  identifier_matched: "Identifier matched",
  technician_inspected: "Technician inspected",
  under_review: "Under review",
  rejected: "Rejected"
};

export const REPAIR_STATUS_LABELS: Record<RepairStatus, string> = {
  created: "Created",
  diagnosed: "Diagnosed",
  estimate_sent: "Estimate sent",
  approved: "Approved",
  rejected: "Estimate rejected",
  in_progress: "In progress",
  completed: "Completed",
  customer_confirmed: "Confirmed by owner",
  disputed: "Disputed",
  correction_requested: "Correction requested",
  cancelled: "Cancelled"
};

export function maskIdentifierLast4(last4: string | null | undefined): string {
  if (!last4) return "••••";
  const clean = last4.slice(-4);
  return `••••${clean}`;
}

export function formatCurrencyPaise(
  amountPaise: number,
  currency = "INR",
  locale = "en-IN"
): string {
  return new Intl.NumberFormat(locale, {
    style: "currency",
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  }).format(amountPaise / 100);
}

export function formatLocalDateTime(
  isoUtc: string | Date,
  timeZone = "Asia/Kolkata",
  locale = "en-IN"
): string {
  const date = typeof isoUtc === "string" ? new Date(isoUtc) : isoUtc;
  if (Number.isNaN(date.getTime())) return "Invalid date";
  return new Intl.DateTimeFormat(locale, {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone
  }).format(date);
}
