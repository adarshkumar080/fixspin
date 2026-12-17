import Link from "next/link";
import { redirect } from "next/navigation";
import {
  CATEGORY_LABELS,
  DEVICE_STATUS_LABELS,
  VERIFICATION_LABELS,
  formatLocalDateTime,
  type DeviceCategory,
  type DeviceStatus,
  type VerificationState
} from "@fixspin/shared";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { listMyDevices } from "@/lib/services/device-service";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { Badge, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function DevicesPage({
  searchParams
}: {
  searchParams: Promise<{ cursor?: string }>;
}) {
  const cfg = getPublicConfig();
  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">My Devices</h1>
        <SetupRequiredBanner context="My Devices" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  const { cursor } = await searchParams;
  const { items, nextCursor } = await listMyDevices({
    db,
    actorId: actor.id,
    cursor: cursor ?? null,
    limit: 20
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">My Devices</h1>
          <p className="text-sm text-slate-600">
            Devices currently registered under your ownership.
          </p>
        </div>
        <Link
          href="/devices/new"
          className="rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
        >
          Register device
        </Link>
      </div>

      {items.length === 0 ? (
        <Card>
          <p className="text-sm font-medium text-slate-800">No devices registered yet.</p>
          <p className="mt-1 text-sm text-slate-600">
            Register a smartphone, laptop, or other device to issue a FixSpin ID and start a repair
            passport.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link
              href="/scan"
              className="inline-block rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50"
            >
              Scan QR Code
            </Link>
            <Link
              href="/devices/new"
              className="inline-block rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
            >
              Register Manually
            </Link>
          </div>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {items.map((d) => (
            <Card key={d.id} className="flex flex-col justify-between gap-3">
              <div>
                <div className="flex items-start justify-between gap-2">
                  <p className="font-mono text-sm font-bold text-teal-900">{d.fixspinId}</p>
                  <Badge tone="info">
                    {DEVICE_STATUS_LABELS[d.status as DeviceStatus] ?? d.status}
                  </Badge>
                </div>
                <h2 className="mt-1 text-lg font-semibold text-slate-900">
                  {d.brand} {d.model}
                </h2>
                <p className="text-xs text-slate-600">
                  {CATEGORY_LABELS[d.category as DeviceCategory] ?? d.category} •{" "}
                  {VERIFICATION_LABELS[d.verificationState as VerificationState] ??
                    d.verificationState}
                </p>
              </div>
              <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-600">
                <span>Added {formatLocalDateTime(d.createdAt, cfg.timeZone, cfg.locale)}</span>
                <Link
                  href={`/devices/${encodeURIComponent(d.fixspinId)}`}
                  className="font-semibold text-teal-800 underline"
                >
                  View passport
                </Link>
              </div>
            </Card>
          ))}
        </div>
      )}

      {nextCursor ? (
        <div>
          <Link
            href={`/devices?cursor=${encodeURIComponent(nextCursor)}`}
            className="inline-block rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50"
          >
            Next page
          </Link>
        </div>
      ) : null}
    </div>
  );
}
