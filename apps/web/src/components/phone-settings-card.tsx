"use client";

import * as React from "react";
import { Alert, Button, Card, Input, Label } from "@/components/ui/primitives";

export function PhoneSettingsCard({ initialPhoneMasked }: { initialPhoneMasked: string | null }) {
  const [phone, setPhone] = React.useState("");
  const [savedMasked, setSavedMasked] = React.useState(initialPhoneMasked);
  const [status, setStatus] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setStatus(null);
    setError(null);
    setBusy(true);
    try {
      const res = await fetch("/api/account/phone", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone })
      });
      const data = (await res.json()) as { phoneMasked?: string; error?: { message?: string } };
      if (!res.ok) {
        setError(data.error?.message ?? "Could not save mobile number.");
        return;
      }
      setSavedMasked(data.phoneMasked ?? null);
      setPhone("");
      setStatus("Mobile number linked. Repair shops can now verify you via OTP.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-4">
      <div>
        <h2 className="text-base font-semibold text-slate-900">Mobile Number (for Shop OTP)</h2>
        <p className="mt-1 text-xs text-slate-600">
          {savedMasked
            ? `Linked mobile: ${savedMasked} (stored as encrypted hash; never shared publicly)`
            : "Link your mobile number so repair shops can look up your devices with your OTP."}
        </p>
      </div>
      {error ? <Alert tone="danger">{error}</Alert> : null}
      {status ? <Alert tone="success">{status}</Alert> : null}
      <form onSubmit={handleSave} className="flex flex-wrap items-end gap-3">
        <div className="min-w-[220px] flex-1 space-y-1">
          <Label htmlFor="account-phone">Mobile number</Label>
          <Input
            id="account-phone"
            type="tel"
            placeholder="9876543210"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
            required
          />
        </div>
        <Button type="submit" disabled={busy}>
          {busy ? "Saving..." : savedMasked ? "Update mobile" : "Link mobile"}
        </Button>
      </form>
    </Card>
  );
}
