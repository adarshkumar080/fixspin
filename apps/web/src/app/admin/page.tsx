import { redirect } from "next/navigation";
import { isMongoConfigured } from "@/lib/env";
import { getOptionalAuthenticatedActor } from "@/lib/request-context";
import { SetupRequiredBanner } from "@/components/setup-required-banner";
import { AdminDisputeQueue } from "@/components/admin-dispute-queue";
import { Alert, Card } from "@/components/ui/primitives";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  if (!isMongoConfigured()) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-slate-900">Platform Admin Review Queue</h1>
        <SetupRequiredBanner context="Admin review queue" />
      </div>
    );
  }

  const { actor, db } = await getOptionalAuthenticatedActor();
  if (!actor || !db) {
    redirect("/login");
  }

  if (actor.role !== "platform_admin") {
    return (
      <Alert tone="danger" title="Permission denied">
        This review queue is restricted to platform administrators.
      </Alert>
    );
  }

  const [disputeRows, activeDevices, finalizedRepairs, openDisputes] = await Promise.all([
    db
      .collection<{
        id: string;
        deviceId: string;
        repairJobId: string | null;
        reason: string;
        status: string;
        resolutionNotes: string | null;
        createdAt: Date;
      }>("disputes")
      .find({})
      .sort({ createdAt: -1 })
      .limit(30)
      .toArray(),
    db.collection("devices").countDocuments({ status: "active" }),
    db.collection("repair_records").countDocuments({}),
    db.collection("disputes").countDocuments({ status: { $in: ["open", "under_review"] } })
  ]);

  const devIds = [...new Set(disputeRows.map((d) => d.deviceId))];
  const devs =
    devIds.length > 0
      ? await db
          .collection<{ id: string; fixspinId: string; brand: string; model: string }>("devices")
          .find({ id: { $in: devIds } })
          .toArray()
      : [];
  const devMap = new Map(devs.map((d) => [d.id, d]));

  const initialDisputes = disputeRows.map((d) => {
    const dev = devMap.get(d.deviceId);
    return {
      id: d.id,
      device_id: d.deviceId,
      repair_job_id: d.repairJobId,
      reason: d.reason,
      status: d.status,
      resolution_notes: d.resolutionNotes,
      created_at: d.createdAt.toISOString(),
      devices: dev ? { fixspin_id: dev.fixspinId, brand: dev.brand, model: dev.model } : null
    };
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">Platform Admin Review Queue</h1>
        <p className="text-sm text-slate-600">
          Privacy-safe aggregate counts and audited dispute resolution.
        </p>
      </div>

      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <p className="text-xs text-slate-600">Active Devices</p>
          <p className="text-2xl font-bold text-slate-900">{activeDevices}</p>
        </Card>
        <Card>
          <p className="text-xs text-slate-600">Finalized Repairs</p>
          <p className="text-2xl font-bold text-slate-900">{finalizedRepairs}</p>
        </Card>
        <Card>
          <p className="text-xs text-slate-600">Open Disputes</p>
          <p className="text-2xl font-bold text-slate-900">{openDisputes}</p>
        </Card>
      </div>

      <AdminDisputeQueue initialDisputes={initialDisputes} />
    </div>
  );
}
