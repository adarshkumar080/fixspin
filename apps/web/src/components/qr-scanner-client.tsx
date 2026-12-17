"use client";

import * as React from "react";
import Link from "next/link";
import { BrowserMultiFormatReader, type IScannerControls } from "@zxing/browser";
import {
  classifyScannedPayload,
  type CameraScannerState,
  type ScannedPayloadClassification
} from "@fixspin/shared";
import { Alert, Badge, Button, Card, Input, Label } from "@/components/ui/primitives";

export function mapCameraErrorToState(err: unknown): CameraScannerState {
  if (err && typeof err === "object" && "name" in err) {
    const name = String((err as { name: unknown }).name);
    if (name === "NotAllowedError" || name === "PermissionDeniedError") {
      return "camera_denied";
    }
    if (
      name === "NotFoundError" ||
      name === "DevicesNotFoundError" ||
      name === "OverconstrainedError"
    ) {
      return "no_camera";
    }
  }
  return "unsupported";
}

export function QrScannerClient() {
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  const controlsRef = React.useRef<IScannerControls | null>(null);
  const [cameraState, setCameraState] = React.useState<CameraScannerState>("idle");
  const [cameras, setCameras] = React.useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = React.useState<string | undefined>(undefined);
  const [manualInput, setManualInput] = React.useState("");
  const [classified, setClassified] = React.useState<ScannedPayloadClassification | null>(null);
  const [dupStatus, setDupStatus] = React.useState<
    "idle" | "checking" | "duplicate" | "unique" | "error"
  >("idle");
  const [scanError, setScanError] = React.useState<string | null>(null);

  const stopCamera = React.useCallback(() => {
    if (controlsRef.current) {
      try {
        controlsRef.current.stop();
      } catch {
        // Ignore stop cleanup issues
      }
      controlsRef.current = null;
    }
    if (videoRef.current && videoRef.current.srcObject) {
      const stream = videoRef.current.srcObject as MediaStream;
      for (const track of stream.getTracks()) track.stop();
      videoRef.current.srcObject = null;
    }
    setCameraState("idle");
  }, []);

  React.useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  function handlePayload(raw: string) {
    setScanError(null);
    setDupStatus("idle");
    setClassified(classifyScannedPayload(raw));
  }

  async function startCamera(deviceIdOverride?: string) {
    setScanError(null);
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraState("no_camera");
      return;
    }
    if (!videoRef.current) {
      setCameraState("unsupported");
      return;
    }

    stopCamera();
    setCameraState("starting");

    try {
      const reader = new BrowserMultiFormatReader();
      const targetDeviceId = deviceIdOverride ?? selectedDeviceId;

      const controls = targetDeviceId
        ? await reader.decodeFromVideoDevice(
            targetDeviceId,
            videoRef.current,
            (result) => {
              if (result) {
                handlePayload(result.getText());
                stopCamera();
              }
            }
          )
        : await reader.decodeFromConstraints(
            {
              video: {
                facingMode: { ideal: "environment" }
              }
            },
            videoRef.current,
            (result) => {
              if (result) {
                handlePayload(result.getText());
                stopCamera();
              }
            }
          );

      controlsRef.current = controls;
      setCameraState("scanning");

      try {
        const listed = await BrowserMultiFormatReader.listVideoInputDevices();
        setCameras(listed);
        if (!selectedDeviceId && listed[0]) {
          setSelectedDeviceId(listed[0].deviceId);
        }
      } catch {
        // Ignore enumerate permission edge cases
      }
    } catch (err) {
      stopCamera();
      const nextState = mapCameraErrorToState(err);
      setCameraState(nextState);
      if (err instanceof Error && err.message) {
        setScanError(err.message);
      }
    }
  }

  async function handleImageUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setScanError(null);
    const objectUrl = URL.createObjectURL(file);
    try {
      const reader = new BrowserMultiFormatReader();
      const result = await reader.decodeFromImageUrl(objectUrl);
      handlePayload(result.getText());
    } catch {
      setScanError("No readable QR code or barcode found in that image.");
    } finally {
      URL.revokeObjectURL(objectUrl);
      e.target.value = "";
    }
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
            <h2 className="text-base font-semibold text-slate-900">Camera QR &amp; Barcode Scanner</h2>
            <p className="text-xs text-slate-600">
              Works across mobile and desktop cameras. Untrusted URLs are automatically blocked.
            </p>
          </div>
          <Badge tone={cameraState === "scanning" ? "success" : "neutral"}>
            State: {cameraState}
          </Badge>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {cameraState !== "scanning" ? (
            <Button type="button" onClick={() => void startCamera()}>
              {cameraState === "starting" ? "Connecting camera..." : "Start camera scan"}
            </Button>
          ) : (
            <Button type="button" variant="secondary" onClick={stopCamera}>
              Stop camera
            </Button>
          )}

          {cameras.length > 1 ? (
            <select
              aria-label="Select camera"
              value={selectedDeviceId ?? ""}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedDeviceId(nextId);
                if (cameraState === "scanning") {
                  void startCamera(nextId);
                }
              }}
              className="rounded-md border border-slate-300 bg-white px-2.5 py-2 text-xs font-medium text-slate-800"
            >
              {cameras.map((cam, idx) => (
                <option key={cam.deviceId} value={cam.deviceId}>
                  {cam.label || `Camera ${idx + 1}`}
                </option>
              ))}
            </select>
          ) : null}

          <label className="cursor-pointer rounded-md border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-800 hover:bg-slate-50">
            Scan QR Image
            <input
              type="file"
              accept="image/*"
              onChange={(e) => void handleImageUpload(e)}
              className="sr-only"
            />
          </label>
        </div>

        {scanError ? (
          <Alert tone="warning" title="Scanner notice">
            {scanError}
          </Alert>
        ) : null}

        {cameraState === "camera_denied" ? (
          <Alert tone="warning" title="Camera permission denied">
            Allow camera access in your browser address bar, upload a QR image, or enter a code
            below.
          </Alert>
        ) : cameraState === "no_camera" ? (
          <Alert tone="info" title="No camera detected">
            No camera was found on this device. You can upload a QR image or use manual entry below.
          </Alert>
        ) : null}

        <div
          className={
            cameraState === "scanning" || cameraState === "starting"
              ? "relative overflow-hidden rounded-lg border-2 border-teal-600 bg-black"
              : "hidden"
          }
        >
          <video
            ref={videoRef}
            muted
            playsInline
            autoPlay
            className="max-h-72 w-full object-cover"
          />
          {cameraState === "scanning" ? (
            <p className="bg-slate-950/75 px-3 py-1.5 text-center text-xs font-medium text-white">
              Point camera at a QR code or serial/IMEI barcode…
            </p>
          ) : null}
        </div>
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
                    Open device passport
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
                    <span className="text-xs font-semibold text-amber-800">
                      Matching record exists (no owner PII disclosed)
                    </span>
                  ) : dupStatus === "unique" ? (
                    <span className="text-xs font-semibold text-teal-800">No duplicate found</span>
                  ) : dupStatus === "error" ? (
                    <span className="text-xs text-slate-600">Sign in to check duplicates</span>
                  ) : null}
                </div>
              </Alert>
            ) : classified.kind === "model_code" ? (
              <Alert tone="info" title="Model / Part Code">
                <p>
                  Value: <code>{classified.value}</code>
                </p>
                <Link
                  href={`/devices/new?modelNumber=${encodeURIComponent(classified.value)}`}
                  className="mt-2 inline-block font-semibold underline"
                >
                  Prefill model number in new device form
                </Link>
              </Alert>
            ) : (
              <Alert tone="info" title="Plain text scanned">
                {classified.value}
              </Alert>
            )}
          </div>
        ) : null}
      </Card>
    </div>
  );
}
