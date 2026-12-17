import Link from "next/link";
import { redirect } from "next/navigation";
import {
  CATEGORY_LABELS,
  DEVICE_STATUS_LABELS,
  MESSAGES_EN,
  VERIFICATION_LABELS,
  formatCurrencyPaise,
  formatLocalDateTime,
  maskIdentifierLast4,
  type DeviceCategory,
  type DeviceStatus,
  type VerificationState
} from "@fixspin/shared";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { getActiveUserBusinessIds } from "@/lib/db/permissions";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { Alert, Badge, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function ShopGrantedDevicePage({
  params
}: {
  params: Promise<{ grantId: string }>;
}) {
  const { grantId } = await params;
  const cfg = getPublicConfig();

  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Granted Device Passport</h1>
        <SetupRequiredBanner context="Shop device passport" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  const now = new Date();
  const activeBusinessIds = await getActiveUserBusinessIds(db, actor.id);

  const grant = await db
    .collection<{
      id: string;
      deviceId: string;
      granteeType: string;
      granteeId: string;
      scope: string[];
      expiresAt: Date;
      revokedAt: Date | null;
    }>("access_grants")
    .findOne({
      id: grantId,
      revokedAt: null,
      expiresAt: { $gt: now }
    });

  const authorized =
    Boolean(grant) &&
    (actor.role === "platform_admin" ||
      (grant!.granteeType === "user" && grant!.granteeId === actor.id) ||
      (grant!.granteeType === "business" && activeBusinessIds.includes(grant!.granteeId)));

  if (!grant || !authorized) {
    return (
      <div className="space-y-4">
        <Alert tone="danger" title="Device unavailable">
          {MESSAGES_EN.notFoundOrDenied}
        </Alert>
        <Link href="/shop" className="inline-block text-sm font-semibold text-teal-800 underline">
          Return to Technician &amp; Shop Portal
        </Link>
      </div>
    );
  }

  const device = await db
    .collection<{
      id: string;
      category: string;
      brand: string;
      model: string;
      modelNumber: string | null;
      status: string;
      verificationState: string;
      ownerPhoneMasked?: string | null;
    }>("devices")
    .findOne({ id: grant.deviceId }, { projection: { fixspinId: 0 } });

  if (!device) {
    return (
      <div className="space-y-4">
        <Alert tone="danger" title="Device unavailable">
          {MESSAGES_EN.notFoundOrDenied}
        </Alert>
        <Link href="/shop" className="inline-block text-sm font-semibold text-teal-800 underline">
          Return to Technician &amp; Shop Portal
        </Link>
      </div>
    );
  }

  const [identifiers, repairRecords] = await Promise.all([
    db
      .collection<{ id: string; identifierType: string; last4: string }>("device_identifiers")
      .find({ deviceId: device.id }, { projection: { id: 1, identifierType: 1, last4: 1 } })
      .toArray(),
    grant.scope.includes("view_repairs")
      ? db
          .collection<{
            id: string;
            repairJobId: string;
            summary: string;
            workPerformed: string;
            totalAmountPaise: number;
            currency: string;
            finalizedAt: Date;
          }>("repair_records")
          .find({ deviceId: device.id })
          .sort({ finalizedAt: -1 })
          .limit(20)
          .toArray()
      : Promise.resolve([])
  ]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-teal-800">
            Protected Device Passport (FixSpin ID Hidden)
          </p>
          <h1 className="text-2xl font-bold text-slate-900">
            {device.brand} {device.model}
          </h1>
          <p className="text-sm text-slate-600">
            {CATEGORY_LABELS[device.category as DeviceCategory] ?? device.category}
            {device.modelNumber ? ` • Model ${device.modelNumber}` : ""}
            {device.ownerPhoneMasked ? ` • Linked Mobile ${device.ownerPhoneMasked}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="info">
            {DEVICE_STATUS_LABELS[device.status as DeviceStatus] ?? device.status}
          </Badge>
          <Badge tone="neutral">
            {VERIFICATION_LABELS[device.verificationState as VerificationState] ??
              device.verificationState}
          </Badge>
          {grant.scope.includes("create_repair") ? (
            <Link
              href={`/repairs?deviceId=${encodeURIComponent(device.id)}&grantId=${encodeURIComponent(grant.id)}`}
              className="rounded-md bg-teal-700 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-teal-800"
            >
              Start Repair Job
            </Link>
          ) : null}
        </div>
      </div>

      <Card>
        <h2 className="text-base font-semibold text-slate-900">Masked Identifiers</h2>
        {identifiers.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">No identifiers recorded.</p>
        ) : (
          <ul className="mt-2 space-y-2 text-sm">
            {identifiers.map((ident) => (
              <li key={ident.id} className="flex justify-between rounded bg-slate-50 px-3 py-2">
                <span className="font-medium uppercase text-slate-700">{ident.identifierType}</span>
                <span className="font-mono font-semibold text-slate-900">
                  {maskIdentifierLast4(ident.last4)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {grant.scope.includes("view_repairs") ? (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Repair History</h2>
          {repairRecords.length === 0 ? (
            <p className="text-sm text-slate-600">No finalized repair records yet.</p>
          ) : (
            <ul className="space-y-3 text-sm">
              {repairRecords.map((rec) => (
                <li key={rec.id} className="space-y-1 rounded-md border border-slate-200 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="font-semibold text-slate-900">{rec.summary}</p>
                    <span className="text-xs font-semibold text-slate-700">
                      {formatCurrencyPaise(rec.totalAmountPaise, rec.currency, cfg.locale)}
                    </span>
                  </div>
                  <p className="text-slate-700">{rec.workPerformed}</p>
                  <p className="text-xs text-slate-500">
                    Finalized {formatLocalDateTime(rec.finalizedAt, cfg.timeZone, cfg.locale)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}

      <Alert tone="info" title="Privacy protection active">
        Owner&apos;s private FixSpin ID remains hidden. Grant expires{" "}
        {formatLocalDateTime(grant.expiresAt, cfg.timeZone, cfg.locale)}.
      </Alert>
    </div>
  );
}
