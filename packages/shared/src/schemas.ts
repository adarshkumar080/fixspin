import { z } from "zod";
import { validateFixSpinId } from "./fixspin-id.js";

export const UserRoleSchema = z.enum([
  "customer",
  "technician",
  "shop_admin",
  "platform_admin"
]);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const DeviceCategorySchema = z.enum([
  "smartphone",
  "laptop",
  "desktop_pc",
  "tablet",
  "smartwatch",
  "television",
  "washing_machine",
  "appliance",
  "other"
]);
export type DeviceCategory = z.infer<typeof DeviceCategorySchema>;

export const DeviceStatusSchema = z.enum([
  "active",
  "transferred",
  "disputed",
  "archived"
]);
export type DeviceStatus = z.infer<typeof DeviceStatusSchema>;

export const VerificationStateSchema = z.enum([
  "owner_declared",
  "evidence_supported",
  "identifier_matched",
  "technician_inspected",
  "under_review",
  "rejected"
]);
export type VerificationState = z.infer<typeof VerificationStateSchema>;

export const IdentifierTypeSchema = z.enum([
  "serial",
  "imei",
  "imei2",
  "mac",
  "other"
]);
export type IdentifierType = z.infer<typeof IdentifierTypeSchema>;

export const FixSpinIdSchema = z
  .string()
  .trim()
  .superRefine((val, ctx) => {
    const res = validateFixSpinId(val);
    if (!res.valid) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: res.reason ?? "Invalid FixSpin ID"
      });
    }
  });

export const IdentifierInputSchema = z.object({
  identifierType: IdentifierTypeSchema,
  value: z
    .string()
    .trim()
    .min(4, "Identifier must be at least 4 characters")
    .max(64, "Identifier must be at most 64 characters")
    .regex(/^[A-Za-z0-9\-\s:]+$/, "Identifier contains unsupported characters")
});
export type IdentifierInput = z.infer<typeof IdentifierInputSchema>;

export const DeviceSpecsSchema = z
  .object({
    storage: z.string().trim().max(40).optional(),
    ram: z.string().trim().max(40).optional(),
    color: z.string().trim().max(40).optional(),
    purchaseYear: z.number().int().min(1990).max(2100).optional(),
    notes: z.string().trim().max(500).optional()
  })
  .strict();

export const RegisterDeviceInputSchema = z.object({
  category: DeviceCategorySchema,
  brand: z.string().trim().min(1, "Brand is required").max(80),
  model: z.string().trim().min(1, "Model is required").max(120),
  modelNumber: z.string().trim().max(80).optional(),
  specs: DeviceSpecsSchema.optional(),
  identifiers: z.array(IdentifierInputSchema).max(4).optional()
});
export type RegisterDeviceInput = z.infer<typeof RegisterDeviceInputSchema>;

export const UpdateDeviceInputSchema = z.object({
  brand: z.string().trim().min(1).max(80).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  modelNumber: z.string().trim().max(80).nullable().optional(),
  specs: DeviceSpecsSchema.optional()
});
export type UpdateDeviceInput = z.infer<typeof UpdateDeviceInputSchema>;

export const AccessScopeSchema = z.enum([
  "view_passport",
  "view_repairs",
  "create_repair"
]);
export type AccessScope = z.infer<typeof AccessScopeSchema>;

export const CreateAccessCodeInputSchema = z.object({
  deviceId: z.string().uuid(),
  scope: z.array(AccessScopeSchema).min(1).max(3),
  expiresInMinutes: z.number().int().min(5).max(1440).default(30)
});
export type CreateAccessCodeInput = z.infer<typeof CreateAccessCodeInputSchema>;

export const LookupDeviceInputSchema = z.object({
  fixspinId: FixSpinIdSchema,
  accessCode: z
    .string()
    .trim()
    .min(6, "Access code is required")
    .max(32),
  grantTarget: z.enum(["self", "business"]).default("self"),
  businessId: z.string().uuid().optional()
});
export type LookupDeviceInput = z.infer<typeof LookupDeviceInputSchema>;

export const CreateBusinessInputSchema = z.object({
  name: z.string().trim().min(2, "Business name is required").max(120),
  city: z.string().trim().min(2).max(80).optional(),
  regionCode: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z]{2}$/)
    .default("IN")
});

export const InviteBusinessMemberSchema = z.object({
  businessId: z.string().uuid(),
  userEmail: z.string().trim().email(),
  memberRole: z.enum(["technician", "shop_admin"]).default("technician")
});

export const UpdateBusinessMemberStatusSchema = z.object({
  memberId: z.string().uuid(),
  status: z.enum(["active", "suspended", "removed"])
});

export const RepairStatusSchema = z.enum([
  "created",
  "diagnosed",
  "estimate_sent",
  "approved",
  "rejected",
  "in_progress",
  "completed",
  "customer_confirmed",
  "disputed",
  "correction_requested",
  "cancelled"
]);
export type RepairStatus = z.infer<typeof RepairStatusSchema>;

export const CreateRepairJobInputSchema = z.object({
  deviceId: z.string().uuid(),
  grantId: z.string().uuid(),
  intakeNotes: z.string().trim().min(5, "Intake notes must be at least 5 characters").max(2000),
  technicianId: z.string().uuid().optional()
});

export const DiagnoseRepairInputSchema = z.object({
  diagnosisNotes: z.string().trim().min(5, "Diagnosis notes are required").max(4000)
});

export const EstimateLineItemSchema = z.object({
  description: z.string().trim().min(1).max(200),
  kind: z.enum(["labor", "part"]),
  amountPaise: z.number().int().min(0).max(100_000_000)
});

export const SendEstimateInputSchema = z.object({
  laborAmountPaise: z.number().int().min(0).max(100_000_000),
  partsAmountPaise: z.number().int().min(0).max(100_000_000),
  lineItems: z.array(EstimateLineItemSchema).min(1).max(30),
  notes: z.string().trim().max(1000).optional(),
  currency: z.string().trim().toUpperCase().length(3).default("INR")
});

export const CustomerApprovalInputSchema = z.object({
  estimateId: z.string().uuid(),
  decision: z.enum(["approved", "rejected"]),
  reason: z.string().trim().max(500).optional()
});

export const PartEntrySchema = z.object({
  partName: z.string().trim().min(1).max(120),
  partGrade: z.enum(["oem", "aftermarket", "refurbished", "pulled", "unknown"]),
  quantity: z.number().int().min(1).max(50),
  unitPricePaise: z.number().int().min(0).max(100_000_000),
  warrantyMonths: z.number().int().min(0).max(120)
});

export const CompleteRepairInputSchema = z.object({
  summary: z.string().trim().min(5, "Summary is required").max(500),
  workPerformed: z.string().trim().min(5, "Work performed details are required").max(4000),
  parts: z.array(PartEntrySchema).max(30).default([]),
  warrantySummary: z.string().trim().max(500).optional(),
  warrantyDurationDays: z.number().int().min(0).max(3650).default(0)
});

export const CreateAmendmentInputSchema = z.object({
  repairRecordId: z.string().uuid(),
  reason: z.string().trim().min(5, "Amendment reason is required").max(1000),
  fieldDiff: z
    .record(
      z.string().min(1).max(64),
      z.object({
        from: z.string().max(2000),
        to: z.string().max(2000)
      })
    )
    .refine((obj) => Object.keys(obj).length > 0, "At least one field change is required")
});

export const CreateDisputeInputSchema = z.object({
  deviceId: z.string().uuid(),
  repairJobId: z.string().uuid().optional(),
  reason: z.string().trim().min(10, "Please describe the dispute clearly").max(2000)
});

export const ResolveDisputeInputSchema = z.object({
  status: z.enum(["under_review", "resolved", "dismissed"]),
  resolutionNotes: z.string().trim().min(5).max(2000)
});

export const ShareScopeSchema = z.enum(["view_passport", "view_repairs"]);

export const CreateShareLinkInputSchema = z.object({
  deviceId: z.string().uuid(),
  scope: z.array(ShareScopeSchema).min(1).max(2),
  expiresInHours: z.number().int().min(1).max(720).default(72)
});

export const InitiateTransferInputSchema = z.object({
  deviceId: z.string().uuid(),
  toEmail: z.string().trim().email("Valid recipient email is required"),
  expiryDays: z.number().int().min(1).max(30).default(7)
});

export const TransferActionInputSchema = z.object({
  action: z.enum(["accept", "cancel", "dispute"]),
  token: z.string().trim().min(8).optional(),
  reason: z.string().trim().min(10).max(1000).optional()
});

export const ALLOWED_UPLOAD_MIME_TYPES = [
  "image/jpeg",
  "image/png",
  "image/webp",
  "application/pdf"
] as const;

export const MAX_UPLOAD_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
