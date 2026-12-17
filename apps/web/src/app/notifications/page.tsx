import Link from "next/link";
import { redirect } from "next/navigation";
import { formatLocalDateTime } from "@fixspin/shared";
import { getPublicConfig, isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { Badge, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function NotificationsPage() {
  const cfg = getPublicConfig();
  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Notifications &amp; Warranty Reminders</h1>
        <SetupRequiredBanner context="Notifications" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  const now = new Date();
  const in30Days = new Date(now.getTime() + 30 * 86_400_000);

  const owned = await db
    .collection<{ deviceId: string }>("device_ownerships")
    .find({ ownerId: actor.id, endedAt: null })
    .toArray();
  const ownedDeviceIds = owned.map((o) => o.deviceId);

  const [notifications, records] = await Promise.all([
    db
      .collection<{
        id: string;
        title: string;
        body: string;
        targetUrl: string | null;
        readAt: Date | null;
        createdAt: Date;
      }>("notifications")
      .find({ userId: actor.id })
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray(),
    ownedDeviceIds.length > 0
      ? db
          .collection<{ id: string; deviceId: string; summary: string }>("repair_records")
          .find({ deviceId: { $in: ownedDeviceIds } })
          .toArray()
      : Promise.resolve([])
  ]);

  const recordMap = new Map(records.map((r) => [r.id, r]));
  const warranties =
    records.length > 0
      ? await db
          .collection<{
            id: string;
            repairRecordId: string;
            coverageSummary: string;
            endsAt: Date;
          }>("repair_warranties")
          .find({
            repairRecordId: { $in: records.map((r) => r.id) },
            endsAt: { $gte: now, $lte: in30Days }
          })
          .sort({ endsAt: 1 })
          .limit(20)
          .toArray()
      : [];

  const devs =
    ownedDeviceIds.length > 0
      ? await db
          .collection<{ id: string; fixspinId: string; brand: string; model: string }>("devices")
          .find({ id: { $in: ownedDeviceIds } })
          .toArray()
      : [];
  const devMap = new Map(devs.map((d) => [d.id, d]));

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
        {warranties.length === 0 ? (
          <p className="text-sm text-slate-600">No repair warranties expiring within 30 days.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {warranties.map((w) => {
              const rec = recordMap.get(w.repairRecordId);
              const dev = rec ? devMap.get(rec.deviceId) : undefined;
              return (
                <li key={w.id} className="rounded border border-amber-200 bg-amber-50 p-3">
                  <p className="font-semibold text-amber-950">
                    {dev ? `${dev.brand} ${dev.model}` : "Device"} ({dev?.fixspinId ?? ""})
                  </p>
                  <p className="text-xs text-amber-900">
                    {w.coverageSummary} • Expires{" "}
                    {formatLocalDateTime(w.endsAt, cfg.timeZone, cfg.locale)}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Recent Notifications</h2>
        {notifications.length === 0 ? (
          <p className="text-sm text-slate-600">No notifications yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {notifications.map((n) => (
              <li
                key={n.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded border border-slate-200 p-3"
              >
                <div>
                  <p className="font-semibold text-slate-900">{n.title}</p>
                  <p className="text-xs text-slate-600">{n.body}</p>
                  <p className="mt-1 text-xs text-slate-500">
                    {formatLocalDateTime(n.createdAt, cfg.timeZone, cfg.locale)}
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={n.readAt ? "neutral" : "info"}>
                    {n.readAt ? "Read" : "Unread"}
                  </Badge>
                  {n.targetUrl ? (
                    <Link
                      href={n.targetUrl}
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
