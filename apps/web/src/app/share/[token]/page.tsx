import {
  CATEGORY_LABELS,
  DEVICE_STATUS_LABELS,
  MESSAGES_EN,
  VERIFICATION_LABELS,
  formatCurrencyPaise,
  formatLocalDateTime,
  type DeviceCategory,
  type DeviceStatus,
  type VerificationState
} from "@fixspin/shared";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";
import { getDb } from "@/lib/db/mongo";
import { resolveShareLinkInMongo } from "@/lib/services/transfer-service";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { Alert, Badge, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function PublicSharePassportPage({
  params
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  const cfg = getPublicConfig();

  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Shared Device Passport</h1>
        <SetupRequiredBanner context="Shared device passport" />
      </div>
    );
  }

  let passport = null;
  try {
    const db = await getDb();
    passport = await resolveShareLinkInMongo({
      db,
      rawToken: decodeURIComponent(token)
    });
  } catch {
    passport = null;
  }

  if (!passport) {
    return (
      <Alert tone="danger" title="Share link unavailable">
        This share link is invalid, expired, or has been revoked by the owner.
      </Alert>
    );
  }

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-sm font-bold text-teal-900">{passport.fixspinId}</p>
          <h1 className="text-2xl font-bold text-slate-900">
            {passport.brand} {passport.model}
          </h1>
          <p className="text-xs text-slate-600">
            {CATEGORY_LABELS[passport.category as DeviceCategory] ?? passport.category} • Shared
            read-only passport (expires{" "}
            {formatLocalDateTime(passport.expiresAt, cfg.timeZone, cfg.locale)})
          </p>
        </div>
        <div className="flex gap-2">
          <Badge tone="info">
            {DEVICE_STATUS_LABELS[passport.status as DeviceStatus] ?? passport.status}
          </Badge>
          <Badge tone="neutral">
            {VERIFICATION_LABELS[passport.verificationState as VerificationState] ??
              passport.verificationState}
          </Badge>
        </div>
      </div>

      <Card className="space-y-2">
        <h2 className="text-base font-semibold text-slate-900">Masked Identifiers</h2>
        {passport.identifiers.length === 0 ? (
          <p className="text-sm text-slate-600">No identifiers recorded.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {passport.identifiers.map((ident, idx) => (
              <li
                key={idx}
                className="flex items-center justify-between rounded border border-slate-200 px-3 py-2"
              >
                <span className="uppercase text-slate-700">{ident.identifierType}</span>
                <span className="font-mono font-semibold text-slate-900">
                  {ident.maskedValue}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {passport.scope.includes("view_repairs") ? (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Repair History Summary</h2>
          {passport.repairs.length === 0 ? (
            <p className="text-sm text-slate-600">No finalized repairs recorded.</p>
          ) : (
            <ul className="space-y-3 text-sm">
              {passport.repairs.map((r, idx) => (
                <li key={idx} className="rounded border border-slate-200 p-3">
                  <div className="flex justify-between gap-2 font-semibold">
                    <span>{r.summary}</span>
                    <span>{formatCurrencyPaise(r.totalAmountPaise, r.currency, cfg.locale)}</span>
                  </div>
                  <p className="mt-1 text-slate-700">{r.workPerformed}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Finalized {formatLocalDateTime(r.finalizedAt, cfg.timeZone, cfg.locale)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}

      <Alert tone="info" title="Independent record notice">
        {MESSAGES_EN.disclaimer}
      </Alert>
    </div>
  );
}
