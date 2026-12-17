import Link from "next/link";
import { redirect } from "next/navigation";
import {
  REPAIR_STATUS_LABELS,
  formatLocalDateTime,
  type RepairStatus
} from "@fixspin/shared";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { canViewRepairJob, getActiveUserBusinessIds } from "@/lib/db/permissions";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { CreateRepairForm } from "@/components/create-repair-form";
import { Badge, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function RepairsPage({
  searchParams
}: {
  searchParams: Promise<{ deviceId?: string; grantId?: string }>;
}) {
  const cfg = getPublicConfig();
  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Repair History</h1>
        <SetupRequiredBanner context="Repair history" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  const isShopUser =
    actor.role === "technician" || actor.role === "shop_admin" || actor.role === "platform_admin";
  const sp = await searchParams;
  const now = new Date();

  const [owned, bizIds, userGrants] = await Promise.all([
    db
      .collection<{ deviceId: string }>("device_ownerships")
      .find({ ownerId: actor.id, endedAt: null })
      .toArray(),
    isShopUser ? getActiveUserBusinessIds(db, actor.id) : Promise.resolve([] as string[]),
    isShopUser
      ? db
          .collection<{ deviceId: string }>("access_grants")
          .find({
            granteeType: "user",
            granteeId: actor.id,
            revokedAt: null,
            expiresAt: { $gt: now },
            scope: "view_repairs"
          })
          .toArray()
      : Promise.resolve([] as Array<{ deviceId: string }>)
  ]);

  // Personal accounts see Repair History strictly after registering/owning a device
  if (!isShopUser && owned.length === 0) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Repair History</h1>
          <p className="text-sm text-slate-600">
            Estimates, warranty details, and completed service records for your devices.
          </p>
        </div>

        <Card className="space-y-4">
          <h2 className="text-base font-semibold text-slate-900">No device registered yet</h2>
          <p className="text-sm text-slate-600">
            Repair history appears here after you register or scan your first device into your
            account.
          </p>
          <div className="flex flex-wrap gap-3 pt-1">
            <Link
              href="/scan"
              className="rounded-md bg-teal-700 px-4 py-2 text-sm font-semibold text-white hover:bg-teal-800"
            >
              Scan QR Code
            </Link>
            <Link
              href="/devices/new"
              className="rounded-md border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50"
            >
              Register Manually
            </Link>
          </div>
        </Card>
      </div>
    );
  }

  const filter: Record<string, unknown> = {};
  if (actor.role !== "platform_admin") {
    const deviceIds = [
      ...new Set([...owned.map((o) => o.deviceId), ...userGrants.map((g) => g.deviceId)])
    ];
    filter.$or = [
      ...(isShopUser ? [{ technicianId: actor.id }] : []),
      { customerId: actor.id },
      ...(deviceIds.length ? [{ deviceId: { $in: deviceIds } }] : []),
      ...(bizIds.length ? [{ businessId: { $in: bizIds } }] : [])
    ];
  }

  const candidates = await db
    .collection<{
      id: string;
      deviceId: string;
      customerId: string;
      technicianId: string | null;
      businessId: string | null;
      status: string;
      intakeNotes: string;
      createdAt: Date;
    }>("repair_jobs")
    .find(filter)
    .sort({ createdAt: -1 })
    .limit(40)
    .toArray();

  const jobs = [];
  for (const j of candidates) {
    if (await canViewRepairJob(db, j, actor.id, actor.role)) {
      jobs.push(j);
      if (jobs.length >= 25) break;
    }
  }

  const devIds = [...new Set(jobs.map((j) => j.deviceId))];
  const devs =
    devIds.length > 0
      ? await db
          .collection<{ id: string; fixspinId: string; brand: string; model: string }>("devices")
          .find({ id: { $in: devIds } })
          .toArray()
      : [];
  const devMap = new Map(devs.map((d) => [d.id, d]));

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          {isShopUser ? "Repair Workspace" : "Repair History"}
        </h1>
        <p className="text-sm text-slate-600">
          {isShopUser
            ? "Track active repair jobs, issue INR estimates, and finalize service records."
            : "Review repair estimates, active servicing, and verified service records for your devices."}
        </p>
      </div>

      {isShopUser && sp.deviceId && sp.grantId ? (
        <CreateRepairForm deviceId={sp.deviceId} grantId={sp.grantId} />
      ) : null}

      {jobs.length === 0 ? (
        <Card>
          <p className="text-sm font-medium text-slate-800">
            {isShopUser ? "No repair jobs found." : "No repairs recorded on your devices yet."}
          </p>
          {isShopUser ? (
            <p className="mt-1 text-sm text-slate-600">
              Open a customer device from the{" "}
              <Link href="/shop" className="font-semibold text-teal-800 underline">
                Technician &amp; Shop Portal
              </Link>{" "}
              to start a repair job.
            </p>
          ) : (
            <p className="mt-1 text-sm text-slate-600">
              When you visit a repair shop, open a device from{" "}
              <Link href="/dashboard" className="font-semibold text-teal-800 underline">
                My Devices
              </Link>{" "}
              and generate a one-time access code so your repair history is recorded here.
            </p>
          )}
        </Card>
      ) : (
        <div className="space-y-3">
          {jobs.map((job) => {
            const dev = devMap.get(job.deviceId);
            return (
              <Card key={job.id} className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="font-mono text-xs font-bold text-teal-900">
                    {dev?.fixspinId ?? "Device"}
                  </p>
                  <h2 className="text-base font-semibold text-slate-900">
                    {dev ? `${dev.brand} ${dev.model}` : "Repair Entry"}
                  </h2>
                  <p className="mt-1 text-sm text-slate-600">{job.intakeNotes}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    Recorded {formatLocalDateTime(job.createdAt, cfg.timeZone, cfg.locale)}
                  </p>
                </div>
                <div className="flex items-center gap-3">
                  <Badge tone="info">
                    {REPAIR_STATUS_LABELS[job.status as RepairStatus] ?? job.status}
                  </Badge>
                  <Link
                    href={`/repairs/${encodeURIComponent(job.id)}`}
                    className="rounded-md border border-slate-300 bg-white px-3 py-1.5 text-sm font-semibold text-slate-900 hover:bg-slate-50"
                  >
                    View details
                  </Link>
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}
