import Link from "next/link";
import { redirect } from "next/navigation";
import { MESSAGES_EN } from "@fixspin/shared";
import { isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const configured = isMongoConfigured();
  if (configured) {
    const { actor } = await getOptionalAuthenticatedActor();
    if (actor) {
      redirect("/dashboard");
    }
  }

  return (
    <div className="space-y-8">
      {!configured ? <SetupRequiredBanner context="Authentication and device storage" /> : null}

      <section className="space-y-4">
        <p className="inline-block rounded-full border border-teal-300 bg-teal-50 px-3 py-1 text-xs font-semibold text-teal-900">
          Independent Device Identity &amp; Repair Passport
        </p>
        <h1 className="text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">
          {MESSAGES_EN.tagline}
        </h1>
        <p className="max-w-2xl text-base text-slate-700">
          Register your smartphones, laptops, and electronics under a random FixSpin ID, keep
          serial/IMEI numbers encrypted at rest, grant short-lived access to technicians, and
          preserve append-only repair records.
        </p>
        <div className="flex flex-wrap gap-3 pt-2">
          <Link
            href="/signup"
            className="rounded-md bg-teal-700 px-5 py-2.5 text-sm font-semibold text-white hover:bg-teal-800"
          >
            Get started
          </Link>
          <Link
            href="/login"
            className="rounded-md border border-slate-300 bg-white px-5 py-2.5 text-sm font-semibold text-slate-900 hover:bg-slate-50"
          >
            Sign in
          </Link>
        </div>
      </section>

      <section aria-label="Core capabilities" className="grid gap-4 sm:grid-cols-3">
        <Card>
          <h2 className="text-base font-semibold text-slate-900">1. Random FixSpin ID</h2>
          <p className="mt-1.5 text-sm text-slate-600">
            Server-generated CSPRNG IDs (e.g. <code>FS-IN-XXXX-XXXX-C</code>) with a check
            character. Never derived from IMEI, serial, or personal data.
          </p>
        </Card>
        <Card>
          <h2 className="text-base font-semibold text-slate-900">2. Scoped Technician Grants</h2>
          <p className="mt-1.5 text-sm text-slate-600">
            Technicians only open a device with your FixSpin ID plus a short-lived owner access
            code. Grants expire and can be revoked immediately.
          </p>
        </Card>
        <Card>
          <h2 className="text-base font-semibold text-slate-900">3. Append-Only Repair Log</h2>
          <p className="mt-1.5 text-sm text-slate-600">
            Diagnosis, itemized estimates in INR, explicit customer approvals, and immutable
            completed repair records with transparent amendments.
          </p>
        </Card>
      </section>
    </div>
  );
}
