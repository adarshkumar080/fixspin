"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Alert, Badge, Button, Card, Input, Label, Select } from "@/components/ui/primitives";

interface DisputeItem {
  id: string;
  device_id: string;
  repair_job_id: string | null;
  reason: string;
  status: string;
  resolution_notes: string | null;
  created_at: string;
  devices: { fixspin_id: string; brand: string; model: string } | null;
}

export function AdminDisputeQueue({ initialDisputes }: { initialDisputes: DisputeItem[] }) {
  const router = useRouter();
  const [notesById, setNotesById] = React.useState<Record<string, string>>({});
  const [statusById, setStatusById] = React.useState<Record<string, string>>({});
  const [error, setError] = React.useState<string | null>(null);
  const [busyId, setBusyId] = React.useState<string | null>(null);

  async function handleResolve(disputeId: string) {
    setError(null);
    setBusyId(disputeId);
    try {
      const res = await fetch("/api/disputes", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          disputeId,
          status: statusById[disputeId] ?? "resolved",
          resolutionNotes: notesById[disputeId] ?? ""
        })
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message ?? "Failed to update dispute.");
        return;
      }
      router.refresh();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div className="space-y-4">
      {error ? (
        <Alert tone="danger" title="Dispute update failed">
          {error}
        </Alert>
      ) : null}

      {initialDisputes.length === 0 ? (
        <Card>
          <p className="text-sm text-slate-600">No disputes in the review queue.</p>
        </Card>
      ) : (
        initialDisputes.map((d) => (
          <Card key={d.id} className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-mono text-xs font-bold text-teal-900">
                  {d.devices?.fixspin_id ?? d.device_id}
                </p>
                <p className="font-semibold text-slate-900">
                  {d.devices ? `${d.devices.brand} ${d.devices.model}` : "Disputed record"}
                </p>
              </div>
              <Badge tone={d.status === "open" ? "danger" : "neutral"}>{d.status}</Badge>
            </div>
            <p className="text-sm text-slate-700">{d.reason}</p>
            {d.resolution_notes ? (
              <p className="text-xs text-slate-600">Resolution: {d.resolution_notes}</p>
            ) : null}

            <div className="grid gap-3 border-t border-slate-200 pt-3 sm:grid-cols-3">
              <div>
                <Label htmlFor={`status-${d.id}`}>Decision</Label>
                <Select
                  id={`status-${d.id}`}
                  value={statusById[d.id] ?? "resolved"}
                  onChange={(e) =>
                    setStatusById((p) => ({ ...p, [d.id]: e.target.value }))
                  }
                >
                  <option value="under_review">Under review</option>
                  <option value="resolved">Resolved</option>
                  <option value="dismissed">Dismissed</option>
                </Select>
              </div>
              <div>
                <Label htmlFor={`notes-${d.id}`}>Resolution notes</Label>
                <Input
                  id={`notes-${d.id}`}
                  placeholder="Enter admin review notes"
                  value={notesById[d.id] ?? ""}
                  onChange={(e) =>
                    setNotesById((p) => ({ ...p, [d.id]: e.target.value }))
                  }
                />
              </div>
              <div className="flex items-end">
                <Button
                  type="button"
                  disabled={busyId === d.id}
                  onClick={() => handleResolve(d.id)}
                >
                  Save decision
                </Button>
              </div>
            </div>
          </Card>
        ))
      )}
    </div>
  );
}
