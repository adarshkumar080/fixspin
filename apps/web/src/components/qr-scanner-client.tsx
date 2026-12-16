"use client";

import * as React from "react";
import Link from "next/link";
import {
  classifyScannedPayload,
  type CameraScannerState,
  type ScannedPayloadClassification
} from "@fixspin/shared";
import { Alert, Badge, Button, Card, Input, Label } from "@/components/ui/primitives";

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (opts?: { formats?: string[] }) => BarcodeDetectorLike;
  }
}

export function mapCameraErrorToState(err: unknown): CameraScannerState {
  if (err && typeof err === "object" && "name" in err) {
    const name = String((err as { name: unknown }).name);
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return "camera_denied";
    }
    if (name === "NotFoundError" || name === "DevicesNotFoundError") {
      return "no_camera";
    }
  }
  return "unsupported";
}

export function QrScannerClient() {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const streamRef = React.useRef<MediaStream | null>(null);
  const [cameraState, setCameraState] = React.useState<CameraScannerState>("idle");
  const [manualInput, setManualInput] = React.useState("");
  const [classified, setClassified] = React.useState<ScannedPayloadClassification | null>(null);
  const [dupStatus, setDupStatus] = React.useState<"idle" | "checking" | "duplicate" | "unique" | "error">("idle");

  React.useEffect(() => {
    return () => {
      if (streamRef.current) {
        for (const track of streamRef.current.getTracks()) track.stop();
      }
    };
  }, []);

  function handlePayload(raw: string) {
    setDupStatus("idle");
    setClassified(classifyScannedPayload(raw));
  }

  async function startCamera() {
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraState("no_camera");
      return;
    }
    if (!window.BarcodeDetector) {
      setCameraState("unsupported");
      return;
    }

    setCameraState("starting");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment" }
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraState("scanning");

      const detector = new window.BarcodeDetector({
        formats: ["qr_code", "code_128", "ean_13", "ean_8", "upc_a"]
      });

      const tick = async () => {
        if (!videoRef.current || !streamRef.current) return;
        try {
          const hits = await detector.detect(videoRef.current);
          const first = hits[0]?.rawValue;
          if (first) {
            handlePayload(first);
            stopCamera();
            return;
          }
        } catch {
          // Ignore single frame decode failures
        }
        if (streamRef.current) {
          requestAnimationFrame(() => void tick());
        }
      };
      requestAnimationFrame(() => void tick());
    } catch (err) {
      setCameraState(mapCameraErrorToState(err));
    }
  }

  function stopCamera() {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) track.stop();
      streamRef.current = null;
    }
    setCameraState("idle");
  }

  async function checkDuplicateIdentifier(value: string) {
    setDupStatus("checking");
    try {
      const res = await fetch("/api/devices/check-identifier", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ identifierType: "serial", value })
      });
      if (!res.ok) {
        setDupStatus("error");
        return;
      }
      const data = (await res.json()) as { duplicateMatch: boolean };
      setDupStatus(data.duplicateMatch ? "duplicate" : "unique");
    } catch {
      setDupStatus("error");
    }
  }

  return (
    <div className="space-y-6">
      <Card className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Camera Scanner</h2>
            <p className="text-xs text-slate-600">
              All scanned codes are treated as untrusted text. External URLs are blocked and never
              auto-opened.
            </p>
          </div>
          <Badge tone="neutral">State: {cameraState}</Badge>
        </div>

        <div className="flex flex-wrap gap-3">
          {cameraState !== "scanning" ? (
            <Button type="button" onClick={startCamera}>
              Start camera scan
            </Button>
          ) : (
            <Button type="button" variant="secondary" onClick={stopCamera}>
              Stop camera
            </Button>
          )}
        </div>

        {cameraState === "camera_denied" ? (
          <Alert tone="warning" title="Camera permission denied">
            Camera access was blocked. Use manual entry below to paste or type a FixSpin ID or
            serial/IMEI barcode.
          </Alert>
        ) : cameraState === "no_camera" ? (
          <Alert tone="info" title="No camera detected">
            No camera was found on this device. Use manual entry below.
          </Alert>
        ) : cameraState === "unsupported" ? (
          <Alert tone="info" title="Browser barcode detector unavailable">
            Your browser does not support native <code>BarcodeDetector</code>. Manual entry below
            works in all browsers.
          </Alert>
        ) : null}

        {cameraState === "scanning" ? (
          <video
            ref={videoRef}
            muted
            playsInline
            className="max-h-64 w-full rounded-md border border-slate-300 bg-black object-cover"
          />
        ) : null}
      </Card>

      <Card className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Manual Entry (Always Available)</h2>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            handlePayload(manualInput);
          }}
          className="flex flex-wrap items-end gap-3"
        >
          <div className="min-w-64 flex-1">
            <Label htmlFor="manual-scan-input">FixSpin ID, barcode, or scanned text</Label>
            <Input
              id="manual-scan-input"
              placeholder="e.g. FS-IN-2345-6789-J or 351234567890123"
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
            />
          </div>
          <Button type="submit">Validate &amp; classify</Button>
        </form>

        {classified ? (
          <div className="pt-2">
            {classified.kind === "fixspin_id" ? (
              <Alert tone="success" title="Valid FixSpin ID">
                <p className="font-mono font-bold">{classified.fixspinId}</p>
                <div className="mt-2 flex flex-wrap gap-3">
                  <Link
                    href={`/devices/${encodeURIComponent(classified.fixspinId)}`}
                    className="font-semibold underline"
                  >
                    Open owner passport
                  </Link>
                  <Link href="/shop" className="font-semibold underline">
                    Technician lookup (with access code)
                  </Link>
                </div>
              </Alert>
            ) : classified.kind === "untrusted_url" ? (
              <Alert tone="danger" title="Blocked untrusted URL">
                {classified.reason}
              </Alert>
            ) : classified.kind === "invalid_fixspin_id" ? (
              <Alert tone="danger" title="Damaged or invalid FixSpin ID">
                {classified.reason}
              </Alert>
            ) : classified.kind === "barcode_identifier" ? (
              <Alert tone="info" title="Barcode / Identifier Candidate">
                <p>
                  Detected candidate value: <code>{classified.value}</code>
                </p>
                <div className="mt-2 flex flex-wrap items-center gap-3">
                  <Link
                    href={`/devices/new?identifier=${encodeURIComponent(classified.value)}`}
                    className="font-semibold underline"
                  >
                    Prefill new device registration
                  </Link>
                  <Button
                    type="button"
                    variant="secondary"
                    className="px-3 py-1 text-xs"
                    onClick={() => checkDuplicateIdentifier(classified.value)}
                  >
                    Check if identifier is already recorded
                  </Button>
                  {dupStatus === "duplicate" ? (
                    <Badge tone="warning">Identifier match found in registry</Badge>
                  ) : dupStatus === "unique" ? (
                    <Badge tone="success">No duplicate identifier match</Badge>
                  ) : dupStatus === "error" ? (
                    <Badge tone="neutral">Sign in / setup required to check</Badge>
                  ) : null}
                </div>
              </Alert>
            ) : classified.kind === "model_code" ? (
              <Alert tone="info" title="Model-only code detected">
                <p>
                  Model code: <code>{classified.value}</code>.{" "}
                  <Link
                    href={`/devices/new?modelNumber=${encodeURIComponent(classified.value)}`}
                    className="font-semibold underline"
                  >
                    Prefill model number
                  </Link>
                </p>
              </Alert>
            ) : (
              <Alert tone="warning" title="Plain text payload">
                Scanned text did not match a FixSpin ID or identifier barcode:{" "}
                <code>{classified.value || "(empty)"}</code>
              </Alert>
            )}
          </div>
        ) : null}
      </Card>
    </div>
  );
}
