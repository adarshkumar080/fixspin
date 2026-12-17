import Link from "next/link";
import { redirect } from "next/navigation";
import {
  CATEGORY_LABELS,
  MESSAGES_EN,
  formatCurrencyPaise,
  formatLocalDateTime,
  type DeviceCategory
} from "@fixspin/shared";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { getDevicePassportByFixSpinId } from "@/lib/services/device-service";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { PrintCertificateButton } from "@/components/print-certificate-button";
import { Alert, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function DeviceCertificatePage({
  params
}: {
  params: Promise<{ fixspinId: string }>;
}) {
  const { fixspinId } = await params;
  const cfg = getPublicConfig();

  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Repair Passport Certificate</h1>
        <SetupRequiredBanner context="Repair certificate" />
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
      requestId: "ssr-certificate",
      ...(actor.role === "platform_admin" ? { adminReason: "Admin certificate export" } : {})
    });
  } catch {
    passport = null;
  }

  if (!passport) {
    return (
      <Alert tone="danger" title="Certificate unavailable">
        {MESSAGES_EN.notFoundOrDenied}
      </Alert>
    );
  }

  const records = await db
    .collection<{
      id: string;
      summary: string;
      workPerformed: string;
      totalAmountPaise: number;
      currency: string;
      finalizedAt: Date;
    }>("repair_records")
    .find({ deviceId: passport.id })
    .sort({ finalizedAt: -1 })
    .toArray();

  return (
    <div className="mx-auto max-w-3xl space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link
          href={`/devices/${encodeURIComponent(passport.fixspinId)}`}
          className="text-sm font-semibold text-teal-800 underline"
        >
          Back to passport
        </Link>
        <PrintCertificateButton />
      </div>

      <Card className="space-y-6 border-2 border-slate-300 p-6">
        <div className="border-b border-slate-200 pb-4">
          <p className="text-xs font-semibold uppercase tracking-wider text-teal-800">
            FixSpin Repair Passport Certificate
          </p>
          <h1 className="mt-1 text-2xl font-bold text-slate-900">
            {passport.brand} {passport.model}
          </h1>
          <p className="font-mono text-sm font-bold text-slate-800">{passport.fixspinId}</p>
          <p className="mt-1 text-xs text-slate-600">
            Category: {CATEGORY_LABELS[passport.category as DeviceCategory] ?? passport.category} •
            Generated {formatLocalDateTime(new Date(), cfg.timeZone, cfg.locale)}
          </p>
        </div>

        <div>
          <h2 className="text-sm font-semibold text-slate-900">Masked Device Identifiers</h2>
          {passport.identifiers.length === 0 ? (
            <p className="mt-1 text-xs text-slate-600">None recorded.</p>
          ) : (
            <ul className="mt-2 space-y-1 text-xs">
              {passport.identifiers.map((i) => (
                <li key={i.id}>
                  <strong className="uppercase">{i.identifierType}:</strong>{" "}
                  <span className="font-mono">{i.maskedValue}</span>
                </li>
              ))}
            </ul>
          )}
        </div>

        <div>
          <h2 className="text-sm font-semibold text-slate-900">Recorded Repairs</h2>
          {records.length === 0 ? (
            <p className="mt-1 text-xs text-slate-600">No finalized repairs recorded.</p>
          ) : (
            <ul className="mt-2 space-y-2 text-xs">
              {records.map((r) => (
                <li key={r.id} className="rounded border border-slate-200 p-3">
                  <div className="flex justify-between font-semibold">
                    <span>{r.summary}</span>
                    <span>
                      {formatCurrencyPaise(r.totalAmountPaise, r.currency, cfg.locale)}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-700">{r.workPerformed}</p>
                  <p className="mt-1 text-slate-500">
                    Finalized {formatLocalDateTime(r.finalizedAt, cfg.timeZone, cfg.locale)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>

        <p className="border-t border-slate-200 pt-4 text-xs text-slate-600">
          {MESSAGES_EN.disclaimer}
        </p>
      </Card>
    </div>
  );
}
