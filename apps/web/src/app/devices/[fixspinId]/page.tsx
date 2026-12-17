import Link from "next/link";
import { redirect } from "next/navigation";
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
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { getDevicePassportByFixSpinId } from "@/lib/services/device-service";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { DeviceAccessPanel } from "@/components/device-access-panel";
import { DeviceTransferSharePanel } from "@/components/device-transfer-share-panel";
import { Alert, Badge, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function DevicePassportPage({
  params
}: {
  params: Promise<{ fixspinId: string }>;
}) {
  const { fixspinId } = await params;
  const cfg = getPublicConfig();

  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Device Passport</h1>
        <SetupRequiredBanner context="Device passport" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  let passport = null;
  try {
    passport = await getDevicePassportByFixSpinId({
      db,
      actorId: actor.id,
      actorRole: actor.role,
      rawFixSpinId: decodeURIComponent(fixspinId),
      requestId: "ssr-passport",
      ...(actor.role === "platform_admin" ? { adminReason: "Platform admin passport inspection" } : {})
    });
  } catch {
    passport = null;
  }

  if (!passport) {
    return (
      <div className="space-y-4">
        <Alert tone="danger" title="Device unavailable">
          {MESSAGES_EN.notFoundOrDenied}
        </Alert>
        <Link href="/devices" className="inline-block text-sm font-semibold text-teal-800 underline">
          Return to My Devices
        </Link>
      </div>
    );
  }

  let initialGrants: Array<{
    id: string;
    grantee_type: string;
    grantee_id: string;
    scope: string[];
    expires_at: string;
    revoked_at: string | null;
    created_at: string;
  }> = [];
  let initialShareLinks: Array<{
    id: string;
    scope: string[];
    expires_at: string;
    revoked_at: string | null;
  }> = [];

  if (passport.accessMode === "owner") {
    const [gRows, sRows] = await Promise.all([
      db
        .collection<{
          id: string;
          granteeType: string;
          granteeId: string;
          scope: string[];
          expiresAt: Date;
          revokedAt: Date | null;
          createdAt: Date;
        }>("access_grants")
        .find({ deviceId: passport.id })
        .sort({ createdAt: -1 })
        .limit(20)
        .toArray(),
      db
        .collection<{
          id: string;
          scope: string[];
          expiresAt: Date;
          revokedAt: Date | null;
        }>("share_links")
        .find({ deviceId: passport.id })
        .sort({ createdAt: -1 })
        .limit(20)
        .toArray()
    ]);

    initialGrants = gRows.map((g) => ({
      id: g.id,
      grantee_type: g.granteeType,
      grantee_id: g.granteeId,
      scope: g.scope,
      expires_at: g.expiresAt.toISOString(),
      revoked_at: g.revokedAt ? g.revokedAt.toISOString() : null,
      created_at: g.createdAt.toISOString()
    }));
    initialShareLinks = sRows.map((l) => ({
      id: l.id,
      scope: l.scope,
      expires_at: l.expiresAt.toISOString(),
      revoked_at: l.revokedAt ? l.revokedAt.toISOString() : null
    }));
  }

  const canSeeRepairs =
    passport.accessMode === "owner" ||
    passport.accessMode === "platform_admin" ||
    passport.grantScopes.includes("view_repairs");

  let repairRecords: Array<{
    id: string;
    repair_job_id: string;
    summary: string;
    work_performed: string;
    total_amount_paise: number;
    currency: string;
    finalized_at: string;
  }> = [];
  let repairAmendments: Array<{
    id: string;
    amends_record_id: string;
    reason: string;
    field_diff: Record<string, { from: string; to: string }>;
    created_at: string;
  }> = [];

  if (canSeeRepairs) {
    const rr = await db
      .collection<{
        id: string;
        repairJobId: string;
        summary: string;
        workPerformed: string;
        totalAmountPaise: number;
        currency: string;
        finalizedAt: Date;
      }>("repair_records")
      .find({ deviceId: passport.id })
      .sort({ finalizedAt: -1 })
      .limit(20)
      .toArray();

    repairRecords = rr.map((r) => ({
      id: r.id,
      repair_job_id: r.repairJobId,
      summary: r.summary,
      work_performed: r.workPerformed,
      total_amount_paise: r.totalAmountPaise,
      currency: r.currency,
      finalized_at: r.finalizedAt.toISOString()
    }));

    const recIds = repairRecords.map((r) => r.id);
    if (recIds.length > 0) {
      const ra = await db
        .collection<{
          id: string;
          amendsRecordId: string;
          reason: string;
          fieldDiff: Record<string, { from: string; to: string }>;
          createdAt: Date;
        }>("repair_amendments")
        .find({ amendsRecordId: { $in: recIds } })
        .sort({ createdAt: 1 })
        .limit(50)
        .toArray();

      repairAmendments = ra.map((a) => ({
        id: a.id,
        amends_record_id: a.amendsRecordId,
        reason: a.reason,
        field_diff: a.fieldDiff,
        created_at: a.createdAt.toISOString()
      }));
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="font-mono text-sm font-bold text-teal-900">
            {passport.accessMode === "grant" ? "Protected Passport (FixSpin ID Hidden)" : passport.fixspinId}
          </p>
          <h1 className="text-2xl font-bold text-slate-900">
            {passport.brand} {passport.model}
          </h1>
          <p className="text-sm text-slate-600">
            {CATEGORY_LABELS[passport.category as DeviceCategory] ?? passport.category}
            {passport.modelNumber ? ` • Model ${passport.modelNumber}` : ""}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="info">
            {DEVICE_STATUS_LABELS[passport.status as DeviceStatus] ?? passport.status}
          </Badge>
          <Badge tone="neutral">
            {VERIFICATION_LABELS[passport.verificationState as VerificationState] ??
              passport.verificationState}
          </Badge>
          <Link
            href={`/devices/${encodeURIComponent(passport.fixspinId)}/certificate`}
            className="rounded-md border border-slate-300 bg-white px-3 py-1 text-xs font-semibold text-slate-800 hover:bg-slate-50"
          >
            Certificate / Print
          </Link>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <h2 className="text-base font-semibold text-slate-900">Masked Identifiers</h2>
          <p className="mt-1 text-xs text-slate-600">
            Serial and IMEI values are encrypted at rest and masked to the last 4 characters.
          </p>
          {passport.identifiers.length === 0 ? (
            <p className="mt-3 text-sm text-slate-600">No identifiers recorded.</p>
          ) : (
            <ul className="mt-3 space-y-2 text-sm">
              {passport.identifiers.map((ident) => (
                <li
                  key={ident.id}
                  className="flex items-center justify-between rounded-md border border-slate-200 px-3 py-2"
                >
                  <span className="font-medium uppercase text-slate-700">
                    {ident.identifierType}
                  </span>
                  <span className="font-mono font-semibold text-slate-900">
                    {ident.maskedValue}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-slate-900">Specifications &amp; Tenure</h2>
          <dl className="mt-3 space-y-2 text-sm">
            <div className="flex justify-between">
              <dt className="text-slate-600">Registered</dt>
              <dd className="font-medium text-slate-900">
                {formatLocalDateTime(passport.createdAt, cfg.timeZone, cfg.locale)}
              </dd>
            </div>
            {passport.ownershipStartedAt ? (
              <div className="flex justify-between">
                <dt className="text-slate-600">Current ownership since</dt>
                <dd className="font-medium text-slate-900">
                  {formatLocalDateTime(passport.ownershipStartedAt, cfg.timeZone, cfg.locale)}
                </dd>
              </div>
            ) : null}
            {Object.entries(passport.specs).map(([k, v]) => (
              <div key={k} className="flex justify-between">
                <dt className="capitalize text-slate-600">{k}</dt>
                <dd className="font-medium text-slate-900">{String(v)}</dd>
              </div>
            ))}
          </dl>
        </Card>
      </div>

      {canSeeRepairs ? (
        <Card className="space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">Repair Passport History</h2>
            <Link href="/repairs" className="text-xs font-semibold text-teal-800 underline">
              View all repair jobs
            </Link>
          </div>
          {repairRecords.length === 0 ? (
            <p className="text-sm text-slate-600">No finalized repair records yet.</p>
          ) : (
            <ul className="space-y-3 text-sm">
              {repairRecords.map((rec) => {
                const linked = repairAmendments.filter((a) => a.amends_record_id === rec.id);
                return (
                  <li key={rec.id} className="space-y-2 rounded-md border border-slate-200 p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="font-semibold text-slate-900">{rec.summary}</p>
                      <span className="text-xs font-semibold text-slate-700">
                        {formatCurrencyPaise(rec.total_amount_paise, rec.currency, cfg.locale)}
                      </span>
                    </div>
                    <p className="text-slate-700">{rec.work_performed}</p>
                    <div className="flex items-center justify-between text-xs text-slate-500">
                      <span>
                        Finalized {formatLocalDateTime(rec.finalized_at, cfg.timeZone, cfg.locale)}
                      </span>
                      <Link
                        href={`/repairs/${encodeURIComponent(rec.repair_job_id)}`}
                        className="font-semibold text-teal-800 underline"
                      >
                        Full job log
                      </Link>
                    </div>
                    {linked.length > 0 ? (
                      <div className="mt-2 space-y-1 border-t border-slate-100 pt-2">
                        {linked.map((am) => (
                          <div key={am.id} className="rounded bg-amber-50 p-2 text-xs text-amber-950">
                            <strong>Amendment:</strong> {am.reason} (
                            {formatLocalDateTime(am.created_at, cfg.timeZone, cfg.locale)})
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      ) : null}

      {passport.accessMode === "owner" ? (
        <>
          <DeviceAccessPanel deviceId={passport.id} initialGrants={initialGrants} />
          <div id="transfer">
            <DeviceTransferSharePanel
              deviceId={passport.id}
              initialShareLinks={initialShareLinks}
            />
          </div>
        </>
      ) : passport.accessMode === "grant" ? (
        <Alert tone="info" title="Scoped technician/shop access">
          Active grant scopes: {passport.grantScopes.join(", ") || "view_passport"}
        </Alert>
      ) : null}

      <Alert tone="info" title="Record notice">
        {MESSAGES_EN.disclaimer}
      </Alert>
    </div>
  );
}
