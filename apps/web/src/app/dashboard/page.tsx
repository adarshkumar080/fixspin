import Link from "next/link";
import { redirect } from "next/navigation";
import {
  CATEGORY_LABELS,
  DEVICE_STATUS_LABELS,
  REPAIR_STATUS_LABELS,
  VERIFICATION_LABELS,
  formatLocalDateTime,
  type DeviceCategory,
  type DeviceStatus,
  type RepairStatus,
  type VerificationState
} from "@fixspin/shared";
import { hashRecipientEmail } from "@fixspin/shared/crypto";
import { Plus, QrCode, Smartphone } from "lucide-react";
import { getPublicConfig, getServerSecrets, isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { listMyDevices } from "@/lib/services/device-service";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { Alert, Badge, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  const cfg = getPublicConfig();
  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">My Devices</h1>
        <SetupRequiredBanner context="Dashboard" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  const isShopUser =
    actor.role === "technician" || actor.role === "shop_admin" || actor.role === "platform_admin";

  // Dedicated Shop / Technician view — never mixed into Personal accounts
  if (isShopUser) {
    const activeJobs = await db
      .collection<{
        id: string;
        deviceId: string;
        status: string;
        intakeNotes: string;
        createdAt: Date;
      }>("repair_jobs")
      .find(actor.role === "platform_admin" ? {} : { technicianId: actor.id })
      .sort({ createdAt: -1 })
      .limit(5)
      .toArray();

    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-slate-900">Welcome, {actor.displayName}</h1>
            <p className="text-sm text-slate-600">Technician &amp; Repair Shop Workspace</p>
          </div>
          <Badge tone="info">{actor.role}</Badge>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          <Card>
            <h2 className="text-base font-semibold text-slate-900">Technician &amp; Shop Portal</h2>
            <p className="mt-1 text-sm text-slate-600">
              Open a customer device with FixSpin ID + owner access code or manage your team.
            </p>
            <Link
              href="/shop"
              className="mt-3 inline-block rounded-md bg-teal-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-teal-800"
            >
              Open Shop Portal
            </Link>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-slate-900">Repair Workspace</h2>
            <p className="mt-1 text-sm text-slate-600">
              Diagnose intake issues, submit INR estimates, and finalize repair records.
            </p>
            <Link
              href="/repairs"
              className="mt-3 inline-block text-sm font-semibold text-teal-800 underline"
            >
              Open Repair Workspace ({activeJobs.length})
            </Link>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-slate-900">QR &amp; Barcode Scanner</h2>
            <p className="mt-1 text-sm text-slate-600">
              Scan customer FixSpin QR codes or device serial barcodes safely.
            </p>
            <Link
              href="/scan"
              className="mt-3 inline-block text-sm font-semibold text-teal-800 underline"
            >
              Open Scanner
            </Link>
          </Card>

          {actor.role === "platform_admin" ? (
            <Card>
              <h2 className="text-base font-semibold text-slate-900">Admin Dispute Queue</h2>
              <p className="mt-1 text-sm text-slate-600">
                Review open repair disputes and aggregate platform metrics.
              </p>
              <Link
                href="/admin"
                className="mt-3 inline-block text-sm font-semibold text-teal-800 underline"
              >
                Open Admin Queue
              </Link>
            </Card>
          ) : null}
        </div>
      </div>
    );
  }

  // Personal (customer) first screen: My Devices directly on top
  const { items: devices } = await listMyDevices({
    db,
    actorId: actor.id,
    limit: 20
  });

  const secrets = getServerSecrets();
  const now = new Date();
  let pendingIncomingTransfers = 0;
  if (secrets.hmacKeyHex) {
    const emailHash = hashRecipientEmail(actor.email, secrets.hmacKeyHex);
    pendingIncomingTransfers = await db.collection("ownership_transfers").countDocuments({
      toEmailHash: emailHash,
      status: "pending",
      expiresAt: { $gt: now }
    });
  }

  const unreadNotifications = await db
    .collection("notifications")
    .countDocuments({ userId: actor.id, readAt: null });

  // Repair history only fetched and shown once customer has at least 1 device registered
  const deviceIds = devices.map((d) => d.id);
  const recentRepairs =
    deviceIds.length > 0
      ? await db
          .collection<{
            id: string;
            deviceId: string;
            status: string;
            intakeNotes: string;
            createdAt: Date;
          }>("repair_jobs")
          .find({ deviceId: { $in: deviceIds } })
          .sort({ createdAt: -1 })
          .limit(3)
          .toArray()
      : [];
  const devMap = new Map(devices.map((d) => [d.id, d]));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">My Devices</h1>
          <p className="text-sm text-slate-600">Signed in as {actor.displayName}</p>
        </div>

        {devices.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            <Link
              href="/scan"
              className="inline-flex items-center gap-1.5 rounded-md border border-slate-300 bg-white px-3.5 py-2 text-sm font-semibold text-slate-900 hover:bg-slate-50"
            >
              <QrCode className="h-4 w-4 text-teal-700" aria-hidden="true" />
              Scan QR Code
            </Link>
            <Link
              href="/devices/new"
              className="inline-flex items-center gap-1.5 rounded-md bg-teal-700 px-3.5 py-2 text-sm font-semibold text-white hover:bg-teal-800"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              Register Manually
            </Link>
          </div>
        ) : null}
      </div>

      {pendingIncomingTransfers > 0 ? (
        <Alert tone="info" title="Incoming device transfer waiting">
          You have {pendingIncomingTransfers} pending ownership transfer invitation
          {pendingIncomingTransfers > 1 ? "s" : ""}.{" "}
          <Link href="/transfers" className="font-semibold underline">
            Review &amp; accept transfer
          </Link>
        </Alert>
      ) : null}

      {unreadNotifications > 0 ? (
        <Alert tone="info" title="Alerts & warranty reminders">
          You have {unreadNotifications} unread notification
          {unreadNotifications > 1 ? "s" : ""}.{" "}
          <Link href="/notifications" className="font-semibold underline">
            Open notifications
          </Link>
        </Alert>
      ) : null}

      {devices.length === 0 ? (
        <Card className="space-y-6 border-teal-200 bg-white p-6 sm:p-8">
          <div className="space-y-2">
            <div className="inline-flex h-10 w-10 items-center justify-center rounded-lg bg-teal-50 text-teal-700">
              <Smartphone className="h-5 w-5" aria-hidden="true" />
            </div>
            <h2 className="text-xl font-semibold text-slate-900">
              Add your first device to get started
            </h2>
            <p className="max-w-xl text-sm text-slate-600">
              Your registered smartphones, laptops, and gadgets will appear right here along with
              their verified FixSpin passport and repair history.
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <Link
              href="/scan"
              className="flex flex-col justify-between rounded-lg border-2 border-teal-600 bg-teal-50/60 p-5 transition hover:bg-teal-50"
            >
              <div className="space-y-2">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-teal-700 text-white">
                  <QrCode className="h-5 w-5" aria-hidden="true" />
                </span>
                <h3 className="text-base font-bold text-slate-900">Scan the QR Code</h3>
                <p className="text-sm text-slate-600">
                  Use your phone or laptop camera to scan a FixSpin QR label or serial barcode.
                </p>
              </div>
              <span className="mt-4 inline-block text-sm font-semibold text-teal-800">
                Open Scanner →
              </span>
            </Link>

            <Link
              href="/devices/new"
              className="flex flex-col justify-between rounded-lg border border-slate-300 bg-white p-5 transition hover:border-teal-600 hover:bg-slate-50"
            >
              <div className="space-y-2">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-md bg-slate-900 text-white">
                  <Plus className="h-5 w-5" aria-hidden="true" />
                </span>
                <h3 className="text-base font-bold text-slate-900">Register Manually</h3>
                <p className="text-sm text-slate-600">
                  Enter brand, model, and encrypted serial/IMEI details to issue a new FixSpin ID.
                </p>
              </div>
              <span className="mt-4 inline-block text-sm font-semibold text-slate-900">
                Register Device →
              </span>
            </Link>
          </div>
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2">
          {devices.map((d) => (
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
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600">
                <span>Added {formatLocalDateTime(d.createdAt, cfg.timeZone, cfg.locale)}</span>
                <div className="flex items-center gap-3">
                  <Link
                    href={`/devices/${encodeURIComponent(d.fixspinId)}#transfer`}
                    className="font-medium text-slate-700 hover:text-teal-800 hover:underline"
                  >
                    Transfer
                  </Link>
                  <Link
                    href={`/devices/${encodeURIComponent(d.fixspinId)}`}
                    className="font-semibold text-teal-800 underline"
                  >
                    View passport
                  </Link>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      {devices.length > 0 && recentRepairs.length > 0 ? (
        <section className="space-y-3 pt-2">
          <div className="flex items-center justify-between">
            <h2 className="text-lg font-semibold text-slate-900">Recent Repair History</h2>
            <Link href="/repairs" className="text-sm font-semibold text-teal-800 underline">
              View all repair history
            </Link>
          </div>
          <div className="space-y-2">
            {recentRepairs.map((job) => {
              const dev = devMap.get(job.deviceId);
              return (
                <Card key={job.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">
                      {dev ? `${dev.brand} ${dev.model}` : "Device"} •{" "}
                      <span className="font-mono text-xs text-teal-900">{dev?.fixspinId}</span>
                    </p>
                    <p className="text-xs text-slate-600">{job.intakeNotes}</p>
                  </div>
                  <div className="flex items-center gap-3">
                    <Badge tone="info">
                      {REPAIR_STATUS_LABELS[job.status as RepairStatus] ?? job.status}
                    </Badge>
                    <Link
                      href={`/repairs/${encodeURIComponent(job.id)}`}
                      className="text-xs font-semibold text-teal-800 underline"
                    >
                      Open
                    </Link>
                  </div>
                </Card>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}
