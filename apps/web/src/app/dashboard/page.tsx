import Link from "next/link";
import { redirect } from "next/navigation";
import { isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { Badge, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Dashboard</h1>
        <SetupRequiredBanner context="Dashboard" />
      </div>
    );
  }

  const { actor } = await getOptionalAuthenticatedActor();
  if (!actor) {
    redirect("/login");
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">Welcome, {actor.displayName}</h1>
          <p className="text-sm text-slate-600">Account role and active workspace modules</p>
        </div>
        <Badge tone="info">{actor.role}</Badge>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Card>
          <h2 className="text-base font-semibold text-slate-900">My Devices</h2>
          <p className="mt-1 text-sm text-slate-600">
            View registered devices, issue technician access codes, and inspect passports.
          </p>
          <Link
            href="/devices"
            className="mt-3 inline-block text-sm font-semibold text-teal-800 underline"
          >
            Open My Devices
          </Link>
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-slate-900">Repair Workspace</h2>
          <p className="mt-1 text-sm text-slate-600">
            Review estimates, approve work, confirm completed repairs, or track technician jobs.
          </p>
          <Link
            href="/repairs"
            className="mt-3 inline-block text-sm font-semibold text-teal-800 underline"
          >
            Open Repairs
          </Link>
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-slate-900">Technician &amp; Shop Portal</h2>
          <p className="mt-1 text-sm text-slate-600">
            Look up a customer device with FixSpin ID + access code, or manage shop members.
          </p>
          <Link
            href="/shop"
            className="mt-3 inline-block text-sm font-semibold text-teal-800 underline"
          >
            Open Shop Portal
          </Link>
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-slate-900">QR &amp; Barcode Scanner</h2>
          <p className="mt-1 text-sm text-slate-600">
            Safely classify FixSpin IDs or barcode identifiers with manual entry fallback.
          </p>
          <Link
            href="/scan"
            className="mt-3 inline-block text-sm font-semibold text-teal-800 underline"
          >
            Open Scanner
          </Link>
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-slate-900">Ownership Transfers</h2>
          <p className="mt-1 text-sm text-slate-600">
            Accept incoming device transfers or manage pending transfer invitations.
          </p>
          <Link
            href="/transfers"
            className="mt-3 inline-block text-sm font-semibold text-teal-800 underline"
          >
            Open Transfers
          </Link>
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-slate-900">
            Notifications &amp; Warranties
          </h2>
          <p className="mt-1 text-sm text-slate-600">
            View repair estimate alerts and upcoming 30-day warranty expirations.
          </p>
          <Link
            href="/notifications"
            className="mt-3 inline-block text-sm font-semibold text-teal-800 underline"
          >
            Open Notifications
          </Link>
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-slate-900">Plans &amp; Billing</h2>
          <p className="mt-1 text-sm text-slate-600">
            Customer Free, Technician Pro (₹249/mo), Repair Business (₹699/mo).
          </p>
          <div className="mt-3 flex items-center gap-3">
            <Link href="/pricing" className="text-sm font-semibold text-teal-800 underline">
              View Plans
            </Link>
            <Badge tone="warning">Optional Razorpay</Badge>
          </div>
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-slate-900">Account &amp; Backup Email</h2>
          <p className="mt-1 text-sm text-slate-600">
            Manage sign-in details, verified backup email, data export, and account deletion.
          </p>
          <div className="mt-3 flex gap-4">
            <Link
              href="/settings/account"
              className="text-sm font-semibold text-teal-800 underline"
            >
              Account Settings
            </Link>
            <Link
              href="/settings/privacy"
              className="text-sm font-semibold text-teal-800 underline"
            >
              Privacy
            </Link>
          </div>
        </Card>
      </div>
    </div>
  );
}
