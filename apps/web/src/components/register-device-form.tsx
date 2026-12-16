"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { CATEGORY_LABELS, type DeviceCategory } from "@fixspin/shared";
import { Alert, Button, Card, Input, Label, Select, Textarea } from "@/components/ui/primitives";

const CATEGORIES = Object.keys(CATEGORY_LABELS) as DeviceCategory[];

export function RegisterDeviceForm({
  initialIdentifier = "",
  initialModelNumber = ""
}: {
  initialIdentifier?: string;
  initialModelNumber?: string;
}) {
  const router = useRouter();
  const [category, setCategory] = React.useState<DeviceCategory>("smartphone");
  const [brand, setBrand] = React.useState("");
  const [model, setModel] = React.useState("");
  const [modelNumber, setModelNumber] = React.useState(initialModelNumber);
  const [identifierType, setIdentifierType] = React.useState<"imei" | "serial" | "other">("imei");
  const [identifierValue, setIdentifierValue] = React.useState(initialIdentifier);
  const [storage, setStorage] = React.useState("");
  const [color, setColor] = React.useState("");
  const [notes, setNotes] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [submitting, setSubmitting] = React.useState(false);

  const idempotencyKeyRef = React.useRef<string>(
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random()}`
  );

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const specs: Record<string, unknown> = {};
      if (storage.trim()) specs.storage = storage.trim();
      if (color.trim()) specs.color = color.trim();
      if (notes.trim()) specs.notes = notes.trim();

      const payload = {
        category,
        brand: brand.trim(),
        model: model.trim(),
        ...(modelNumber.trim() ? { modelNumber: modelNumber.trim() } : {}),
        ...(Object.keys(specs).length > 0 ? { specs } : {}),
        ...(identifierValue.trim()
          ? {
              identifiers: [
                {
                  identifierType,
                  value: identifierValue.trim()
                }
              ]
            }
          : {})
      };

      const res = await fetch("/api/devices", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKeyRef.current
        },
        body: JSON.stringify(payload)
      });

      const data = (await res.json()) as {
        fixspinId?: string;
        error?: { message?: string };
      };

      if (!res.ok || !data.fixspinId) {
        setError(data.error?.message ?? "Could not register device.");
        return;
      }

      router.push(`/devices/${encodeURIComponent(data.fixspinId)}`);
      router.refresh();
    } catch {
      setError("Network error while registering device.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Card>
      <form onSubmit={handleSubmit} className="space-y-4">
        {error ? (
          <Alert tone="danger" title="Registration error">
            {error}
          </Alert>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="device-category">Category</Label>
            <Select
              id="device-category"
              value={category}
              onChange={(e) => setCategory(e.target.value as DeviceCategory)}
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABELS[c]}
                </option>
              ))}
            </Select>
          </div>

          <div>
            <Label htmlFor="device-brand">Brand</Label>
            <Input
              id="device-brand"
              required
              placeholder="e.g. Nothing, Apple, Lenovo"
              value={brand}
              onChange={(e) => setBrand(e.target.value)}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="device-model">Model name</Label>
            <Input
              id="device-model"
              required
              placeholder="e.g. Phone (2), ThinkPad X1"
              value={model}
              onChange={(e) => setModel(e.target.value)}
            />
          </div>

          <div>
            <Label htmlFor="device-model-number">Model number (optional)</Label>
            <Input
              id="device-model-number"
              placeholder="e.g. A065"
              value={modelNumber}
              onChange={(e) => setModelNumber(e.target.value)}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="device-id-type">Primary identifier type (optional)</Label>
            <Select
              id="device-id-type"
              value={identifierType}
              onChange={(e) =>
                setIdentifierType(e.target.value as "imei" | "serial" | "other")
              }
            >
              <option value="imei">IMEI</option>
              <option value="serial">Serial Number</option>
              <option value="other">Other</option>
            </Select>
          </div>

          <div>
            <Label htmlFor="device-id-val">Identifier value (encrypted at rest)</Label>
            <Input
              id="device-id-val"
              placeholder="Masked to last 4 digits after saving"
              value={identifierValue}
              onChange={(e) => setIdentifierValue(e.target.value)}
            />
          </div>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <Label htmlFor="device-storage">Storage / Variant (optional)</Label>
            <Input
              id="device-storage"
              placeholder="e.g. 256 GB"
              value={storage}
              onChange={(e) => setStorage(e.target.value)}
            />
          </div>

          <div>
            <Label htmlFor="device-color">Color (optional)</Label>
            <Input
              id="device-color"
              placeholder="e.g. Dark Grey"
              value={color}
              onChange={(e) => setColor(e.target.value)}
            />
          </div>
        </div>

        <div>
          <Label htmlFor="device-notes">Notes (optional)</Label>
          <Textarea
            id="device-notes"
            rows={3}
            placeholder="Purchase or condition notes (never enter passwords or PINs)"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
          />
        </div>

        <div className="flex items-center justify-end gap-3 pt-2">
          <Button type="submit" disabled={submitting}>
            {submitting ? "Generating FixSpin ID..." : "Register device"}
          </Button>
        </div>
      </form>
    </Card>
  );
}
