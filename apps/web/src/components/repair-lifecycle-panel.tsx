"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { formatCurrencyPaise } from "@fixspin/shared";
import {
  Alert,
  Badge,
  Button,
  Card,
  Input,
  Label,
  Select,
  Textarea
} from "@/components/ui/primitives";

interface EstimateRow {
  id: string;
  version: number;
  labor_amount_paise: number;
  parts_amount_paise: number;
  total_amount_paise: number;
  currency: string;
  notes: string | null;
  status: string;
  created_at: string;
}

interface RecordRow {
  id: string;
  summary: string;
  diagnosis: string;
  work_performed: string;
  total_amount_paise: number;
  currency: string;
  finalized_at: string;
}

interface AmendmentRow {
  id: string;
  amends_record_id: string;
  author_role: string;
  reason: string;
  field_diff: Record<string, { from: string; to: string }>;
  created_at: string;
}

export function RepairLifecyclePanel({
  jobId,
  deviceId,
  status,
  isOwner,
  isTech,
  isAdmin,
  estimates,
  record,
  amendments,
  locale
}: {
  jobId: string;
  deviceId: string;
  status: string;
  isOwner: boolean;
  isTech: boolean;
  isAdmin: boolean;
  estimates: EstimateRow[];
  record: RecordRow | null;
  amendments: AmendmentRow[];
  locale: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  // Technician inputs
  const [diagnosisNotes, setDiagnosisNotes] = React.useState("");
  const [laborInr, setLaborInr] = React.useState("500");
  const [partsInr, setPartsInr] = React.useState("1500");
  const [estDescription, setEstDescription] = React.useState("Display / Component replacement");
  const [estNotes, setEstNotes] = React.useState("");

  const [compSummary, setCompSummary] = React.useState("");
  const [workPerformed, setWorkPerformed] = React.useState("");
  const [partName, setPartName] = React.useState("");
  const [partGrade, setPartGrade] = React.useState<"oem" | "aftermarket" | "refurbished">("oem");
  const [warrantyDays, setWarrantyDays] = React.useState("90");

  // Customer approval / dispute
  const [rejectReason, setRejectReason] = React.useState("");
  const [disputeReason, setDisputeReason] = React.useState("");

  // Amendment inputs
  const [amendReason, setAmendReason] = React.useState("");
  const [amendFrom, setAmendFrom] = React.useState("");
  const [amendTo, setAmendTo] = React.useState("");

  async function runAction(action: string, payload: Record<string, unknown> = {}) {
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/repairs/${encodeURIComponent(jobId)}/transition`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, payload })
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message ?? "Action failed.");
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  async function handleSubmitAmendment(e: React.FormEvent) {
    e.preventDefault();
    if (!record) return;
    setError(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/repairs/${encodeURIComponent(jobId)}/amendments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          repairRecordId: record.id,
          reason: amendReason.trim(),
          fieldDiff: {
            workPerformed: {
              from: amendFrom.trim() || record.work_performed,
              to: amendTo.trim()
            }
          }
        })
      });
      const data = (await res.json()) as { error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message ?? "Could not submit amendment.");
        return;
      }
      setAmendReason("");
      setAmendFrom("");
      setAmendTo("");
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  const activeSentEstimate = estimates.find((e) => e.status === "sent");

  return (
    <div className="space-y-6">
      {error ? (
        <Alert tone="danger" title="Action rejected">
          {error}
        </Alert>
      ) : null}

      {/* Technician Actions */}
      {isTech && status === "created" ? (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Submit Diagnosis</h2>
          <Label htmlFor="diag-notes">Inspection &amp; diagnosis notes</Label>
          <Textarea
            id="diag-notes"
            rows={3}
            value={diagnosisNotes}
            onChange={(e) => setDiagnosisNotes(e.target.value)}
            placeholder="Describe diagnostic findings"
          />
          <Button
            type="button"
            disabled={busy || diagnosisNotes.trim().length < 5}
            onClick={() => runAction("diagnose", { diagnosisNotes: diagnosisNotes.trim() })}
          >
            Mark diagnosed
          </Button>
        </Card>
      ) : null}

      {isTech && (status === "diagnosed" || status === "rejected") ? (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">
            Send Itemized Estimate (INR)
          </h2>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="est-desc">Line item description</Label>
              <Input
                id="est-desc"
                value={estDescription}
                onChange={(e) => setEstDescription(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="est-labor">Labor (INR)</Label>
              <Input
                id="est-labor"
                type="number"
                min={0}
                value={laborInr}
                onChange={(e) => setLaborInr(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="est-parts">Parts (INR)</Label>
              <Input
                id="est-parts"
                type="number"
                min={0}
                value={partsInr}
                onChange={(e) => setPartsInr(e.target.value)}
              />
            </div>
          </div>
          <div>
            <Label htmlFor="est-notes">Estimate notes (optional)</Label>
            <Input
              id="est-notes"
              value={estNotes}
              onChange={(e) => setEstNotes(e.target.value)}
            />
          </div>
          <Button
            type="button"
            disabled={busy}
            onClick={() => {
              const laborAmountPaise = Math.round(Number(laborInr || 0) * 100);
              const partsAmountPaise = Math.round(Number(partsInr || 0) * 100);
              runAction("send_estimate", {
                laborAmountPaise,
                partsAmountPaise,
                currency: "INR",
                notes: estNotes.trim() || undefined,
                lineItems: [
                  { description: `${estDescription} (Labor)`, kind: "labor", amountPaise: laborAmountPaise },
                  { description: `${estDescription} (Parts)`, kind: "part", amountPaise: partsAmountPaise }
                ]
              });
            }}
          >
            Send estimate to owner
          </Button>
        </Card>
      ) : null}

      {isTech && status === "approved" ? (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Estimate Approved</h2>
          <p className="text-sm text-slate-600">
            The device owner approved the estimate. Start repair work when ready.
          </p>
          <Button type="button" disabled={busy} onClick={() => runAction("start_work")}>
            Start repair work
          </Button>
        </Card>
      ) : null}

      {isTech && status === "in_progress" ? (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Complete &amp; Finalize Repair</h2>
          <p className="text-xs text-slate-600">
            Completing creates an immutable repair record. Future changes require a linked
            append-only amendment.
          </p>
          <div>
            <Label htmlFor="comp-summary">Completion summary</Label>
            <Input
              id="comp-summary"
              value={compSummary}
              onChange={(e) => setCompSummary(e.target.value)}
              placeholder="e.g. Replaced display assembly and tested sensors"
            />
          </div>
          <div>
            <Label htmlFor="comp-work">Work performed</Label>
            <Textarea
              id="comp-work"
              rows={3}
              value={workPerformed}
              onChange={(e) => setWorkPerformed(e.target.value)}
            />
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <Label htmlFor="part-name">Primary part used (optional)</Label>
              <Input
                id="part-name"
                value={partName}
                onChange={(e) => setPartName(e.target.value)}
              />
            </div>
            <div>
              <Label htmlFor="part-grade">Part grade</Label>
              <Select
                id="part-grade"
                value={partGrade}
                onChange={(e) =>
                  setPartGrade(e.target.value as "oem" | "aftermarket" | "refurbished")
                }
              >
                <option value="oem">OEM</option>
                <option value="aftermarket">Aftermarket</option>
                <option value="refurbished">Refurbished</option>
              </Select>
            </div>
            <div>
              <Label htmlFor="warranty-days">Warranty (days)</Label>
              <Input
                id="warranty-days"
                type="number"
                min={0}
                value={warrantyDays}
                onChange={(e) => setWarrantyDays(e.target.value)}
              />
            </div>
          </div>
          <Button
            type="button"
            disabled={busy || compSummary.trim().length < 5 || workPerformed.trim().length < 5}
            onClick={() =>
              runAction("complete", {
                summary: compSummary.trim(),
                workPerformed: workPerformed.trim(),
                warrantyDurationDays: Number(warrantyDays || 0),
                parts: partName.trim()
                  ? [
                      {
                        partName: partName.trim(),
                        partGrade,
                        quantity: 1,
                        unitPricePaise: Math.round(Number(partsInr || 0) * 100),
                        warrantyMonths: Math.floor(Number(warrantyDays || 0) / 30)
                      }
                    ]
                  : []
              })
            }
          >
            Finalize repair record
          </Button>
        </Card>
      ) : null}

      {/* Owner Actions */}
      {isOwner && status === "estimate_sent" && activeSentEstimate ? (
        <Card className="space-y-4">
          <h2 className="text-base font-semibold text-slate-900">
            Review Estimate v{activeSentEstimate.version}
          </h2>
          <p className="text-lg font-bold text-slate-900">
            Total:{" "}
            {formatCurrencyPaise(
              activeSentEstimate.total_amount_paise,
              activeSentEstimate.currency,
              locale
            )}
          </p>
          <p className="text-xs text-slate-600">
            Labor:{" "}
            {formatCurrencyPaise(
              activeSentEstimate.labor_amount_paise,
              activeSentEstimate.currency,
              locale
            )}{" "}
            • Parts:{" "}
            {formatCurrencyPaise(
              activeSentEstimate.parts_amount_paise,
              activeSentEstimate.currency,
              locale
            )}
          </p>
          <div className="flex flex-wrap gap-3">
            <Button
              type="button"
              disabled={busy}
              onClick={() =>
                runAction("approve_estimate", { estimateId: activeSentEstimate.id })
              }
            >
              Approve estimate
            </Button>
            <Button
              type="button"
              variant="danger"
              disabled={busy}
              onClick={() =>
                runAction("reject_estimate", {
                  estimateId: activeSentEstimate.id,
                  reason: rejectReason.trim() || "Declined by owner"
                })
              }
            >
              Reject estimate
            </Button>
          </div>
          <div>
            <Label htmlFor="reject-reason">Rejection note (optional)</Label>
            <Input
              id="reject-reason"
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
            />
          </div>
        </Card>
      ) : null}

      {isOwner && status === "completed" ? (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Confirm Completed Repair</h2>
          <p className="text-sm text-slate-600">
            Inspect the completed repair record below, then confirm or request a correction / open
            a dispute.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button type="button" disabled={busy} onClick={() => runAction("confirm")}>
              Confirm completed repair
            </Button>
            <Button
              type="button"
              variant="secondary"
              disabled={busy}
              onClick={() => runAction("request_correction")}
            >
              Request record correction
            </Button>
          </div>
        </Card>
      ) : null}

      {/* Estimates History */}
      <Card className="space-y-3">
        <h2 className="text-base font-semibold text-slate-900">Estimates</h2>
        {estimates.length === 0 ? (
          <p className="text-sm text-slate-600">No estimates submitted yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {estimates.map((e) => (
              <li
                key={e.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 px-3 py-2"
              >
                <div>
                  <p className="font-semibold text-slate-900">
                    v{e.version} —{" "}
                    {formatCurrencyPaise(e.total_amount_paise, e.currency, locale)}
                  </p>
                  {e.notes ? <p className="text-xs text-slate-600">{e.notes}</p> : null}
                </div>
                <Badge tone={e.status === "approved" ? "success" : "neutral"}>{e.status}</Badge>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {/* Immutable Finalized Record + Append-Only Amendments */}
      {record ? (
        <Card className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              Finalized Repair Record (Append-Only)
            </h2>
            <Badge tone="success">Immutable snapshot</Badge>
          </div>
          <div className="space-y-2 text-sm">
            <p>
              <strong>Summary:</strong> {record.summary}
            </p>
            <p>
              <strong>Diagnosis:</strong> {record.diagnosis}
            </p>
            <p>
              <strong>Work performed:</strong> {record.work_performed}
            </p>
            <p>
              <strong>Approved total:</strong>{" "}
              {formatCurrencyPaise(record.total_amount_paise, record.currency, locale)}
            </p>
          </div>

          <div className="border-t border-slate-200 pt-3">
            <h3 className="text-sm font-semibold text-slate-800">Linked Amendments</h3>
            {amendments.length === 0 ? (
              <p className="mt-1 text-xs text-slate-600">No amendments filed.</p>
            ) : (
              <ul className="mt-2 space-y-2 text-xs">
                {amendments.map((a) => (
                  <li key={a.id} className="rounded-md border border-amber-200 bg-amber-50 p-3">
                    <p className="font-semibold text-amber-950">
                      Amendment ({a.author_role}) • {new Date(a.created_at).toLocaleString()}
                    </p>
                    <p className="mt-1 text-amber-900">Reason: {a.reason}</p>
                    <pre className="mt-1 overflow-x-auto text-xs text-slate-800">
                      {JSON.stringify(a.field_diff, null, 2)}
                    </pre>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {isTech || isAdmin ? (
            <form onSubmit={handleSubmitAmendment} className="space-y-3 border-t border-slate-200 pt-3">
              <h3 className="text-sm font-semibold text-slate-800">
                Submit Append-Only Amendment
              </h3>
              <div>
                <Label htmlFor="amend-reason">Amendment reason</Label>
                <Input
                  id="amend-reason"
                  required
                  minLength={5}
                  value={amendReason}
                  onChange={(e) => setAmendReason(e.target.value)}
                />
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <div>
                  <Label htmlFor="amend-from">Original value (optional)</Label>
                  <Input
                    id="amend-from"
                    placeholder={record.work_performed}
                    value={amendFrom}
                    onChange={(e) => setAmendFrom(e.target.value)}
                  />
                </div>
                <div>
                  <Label htmlFor="amend-to">Amended work performed note</Label>
                  <Input
                    id="amend-to"
                    required
                    value={amendTo}
                    onChange={(e) => setAmendTo(e.target.value)}
                  />
                </div>
              </div>
              <Button type="submit" variant="secondary" disabled={busy}>
                Append amendment
              </Button>
            </form>
          ) : null}
        </Card>
      ) : null}

      {/* Open Dispute (Owner or Admin) */}
      {(isOwner || isAdmin) && status !== "disputed" && status !== "cancelled" ? (
        <Card className="space-y-3">
          <h2 className="text-base font-semibold text-slate-900">Open a Dispute</h2>
          <Label htmlFor="dispute-reason">Dispute details (minimum 10 characters)</Label>
          <Textarea
            id="dispute-reason"
            rows={2}
            value={disputeReason}
            onChange={(e) => setDisputeReason(e.target.value)}
            placeholder="Describe any billing, quality, or record discrepancy"
          />
          <Button
            type="button"
            variant="danger"
            disabled={busy || disputeReason.trim().length < 10}
            onClick={() =>
              runAction("dispute", { deviceId, reason: disputeReason.trim() })
            }
          >
            Open dispute for admin review
          </Button>
        </Card>
      ) : null}
    </div>
  );
}
