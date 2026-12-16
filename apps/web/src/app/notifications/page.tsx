import Link from "next/link";
import { redirect } from "next/navigation";
import { formatLocalDateTime } from "@fixspin/shared";
import { getPublicConfig } from "@/lib/env";
import { getSupabaseServerClient } from "@/lib/supabase/server";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { Badge, Card } from "@/components/ui/primitives";

export default async function NotificationsPage() {
  const cfg = getPublicConfig();
  if (!cfg.configured) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Notifications &amp; Warranty Reminders</h1>
        <SetupRequiredBanner context="Notifications" />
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

  const nowIso = new Date().toISOString();
  const in30DaysIso = new Date(Date.now() + 30 * 86_400_000).toISOString();

  const [{ data: notifications }, { data: warranties }] = await Promise.all([
    supabase!
      .from("notifications")
      .select("id, title, body, target_url, read_at, created_at")
      .eq("user_id", user.id)
      .order("created_at", { ascending: false })
      .limit(30),
    supabase!
      .from("repair_warranties")
      .select("id, coverage_summary, ends_at, repair_records(summary, devices(fixspin_id, brand, model))")
      .gte("ends_at", nowIso)
      .lte("ends_at", in30DaysIso)
      .order("ends_at", { ascending: true })
      .limit(20)
  ]);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          Notifications &amp; Warranty Reminders
        </h1>
        <p className="text-sm text-slate-600">
          Repair approval updates and repair warranties expiring in the next 30 days.
        </p>
      </div>

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Upcoming Warranty Expirations</h2>
        {!warranties || warranties.length === 0 ? (
          <p className="text-sm text-slate-600">No repair warranties expiring within 30 days.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {warranties.map((w) => {
              const rec = w.repair_records as unknown as {
                summary: string;
                devices: { fixspin_id: string; brand: string; model: string } | null;
              } | null;
              return (
                <li key={w.id as string} className="rounded border border-amber-200 bg-amber-50 p-3">
                  <p className="font-semibold text-amber-950">
                    {rec?.devices ? `${rec.devices.brand} ${rec.devices.model}` : "Device"} (
                    {rec?.devices?.fixspin_id ?? ""})
                  </p>
                  <p className="text-xs text-amber-900">
                    {w.coverage_summary as string} • Expires{" "}
                    {formatLocalDateTime(w.ends_at as string, cfg.timeZone, cfg.locale)}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Recent Notifications</h2>
        {!notifications || notifications.length === 0 ? (
          <p className="text-sm text-slate-600">No notifications yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {notifications.map((n) => (
              <li
                key={n.id as string}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3"
              >
                <div>
                  <p className="font-semibold text-slate-900">{n.title as string}</p>
                  <p className="text-xs text-slate-600">{n.body as string}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {formatLocalDateTime(n.created_at as string, cfg.timeZone, cfg.locale)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={n.read_at ? "neutral" : "info"}>
                    {n.read_at ? "Read" : "Unread"}
                  </Badge>
                  {n.target_url ? (
                    <Link
                      href={n.target_url as string}
                      className="text-xs font-semibold text-teal-800 underline"
                    >
                      Open
                    </Link>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
