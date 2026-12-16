import Link from "next/link";
import { redirect } from "next/navigation";
import {
  CATEGORY_LABELS,
  MESSAGES_EN,
  formatCurrencyPaise,
  formatLocalDateTime,
  type DeviceCategory
} from "@fixspin/shared";
import { getPublicConfig } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { getDevicePassportByFixSpinId } from "@/lib/services/device-service";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { PrintCertificateButton } from "@/components/print-certificate-button";
import { Alert, Card } from "@/components/ui/primitives";

export default async function DeviceCertificatePage({
  params
}: {
  params: Promise<{ fixspinId: string }>;
}) {
  const { fixspinId } = await params;
  const cfg = getPublicConfig();

  if (!cfg.configured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Repair Passport Certificate</h1>
        <SetupRequiredBanner context="Repair certificate" />
      </div>
    );
  }

  const supabase = await getSupabaseServerClient();
  const {
    data: { user }
  } = (await supabase?.auth.getUser()) ?? { data: { user: null } };

  if (!user) {
    redirect("/login");
  }

  const { data: profile } = await supabase!
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();
  const role = (profile?.role as "customer" | "technician" | "shop_admin" | "platform_admin") ?? "customer";

  let passport = null;
  try {
    passport = await getDevicePassportByFixSpinId({
      supabase: supabase!,
      admin: null,
      actorId: user.id,
      actorRole: role,
      rawFixSpinId: decodeURIComponent(fixspinId),
      requestId: "ssr-certificate"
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

  const { data: records } = await supabase!
    .from("repair_records")
    .select("id, summary, work_performed, total_amount_paise, currency, finalized_at")
    .eq("device_id", passport.id)
    .order("finalized_at", { ascending: false });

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
          {!records || records.length === 0 ? (
            <p className="mt-1 text-xs text-slate-600">No finalized repairs recorded.</p>
          ) : (
            <ul className="mt-2 space-y-2 text-xs">
              {records.map((r) => (
                <li key={r.id as string} className="rounded border border-slate-200 p-3">
                  <div className="flex justify-between font-semibold">
                    <span>{r.summary as string}</span>
                    <span>
                      {formatCurrencyPaise(
                        r.total_amount_paise as number,
                        r.currency as string,
                        cfg.locale
                      )}
                    </span>
                  </div>
                  <p className="mt-1 text-slate-700">{r.work_performed as string}</p>
                  <p className="mt-1 text-slate-500">
                    Finalized{" "}
                    {formatLocalDateTime(r.finalized_at as string, cfg.timeZone, cfg.locale)}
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
