import { redirect } from "next/navigation";
import { isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { TransfersClient } from "@/components/transfers-client";

export const dynamic = "force-dynamic";

export default async function TransfersPage() {
  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Ownership Transfers</h1>
        <SetupRequiredBanner context="Ownership transfers" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  const filter =
    actor.role === "platform_admin"
      ? {}
      : { $or: [{ fromOwnerId: actor.id }, { toUserId: actor.id }] };

  const rows = await db
    .collection<{
      id: string;
      deviceId: string;
      status: string;
      expiresAt: Date;
      createdAt: Date;
    }>("ownership_transfers")
    .find(filter)
    .sort({ createdAt: -1 })
    .limit(25)
    .toArray();

  const devIds = [...new Set(rows.map((r) => r.deviceId))];
  const devs =
    devIds.length > 0
      ? await db
          .collection<{ id: string; fixspinId: string; brand: string; model: string }>("devices")
          .find({ id: { $in: devIds } })
          .toArray()
      : [];
  const devMap = new Map(devs.map((d) => [d.id, d]));

  const initialTransfers = rows.map((t) => {
    const d = devMap.get(t.deviceId);
    return {
      id: t.id,
      device_id: t.deviceId,
      status: t.status,
      expires_at: t.expiresAt.toISOString(),
      created_at: t.createdAt.toISOString(),
      devices: d ? { fixspin_id: d.fixspinId, brand: d.brand, model: d.model } : null
    };
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Ownership Transfers</h1>
        <p className="text-sm text-slate-600">
          Accept incoming device transfers or manage your initiated transfer invitations.
        </p>
      </div>

      <TransfersClient initialTransfers={initialTransfers} />
    </div>
  );
}
