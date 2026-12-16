import { QrScannerClient } from "@/components/qr-scanner-client";

export default function ScanPage() {
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">QR &amp; Barcode Scanner</h1>
        <p className="text-sm text-slate-600">
          Validate FixSpin IDs or scan a device label/barcode safely without auto-opening links.
        </p>
      </div>

      <QrScannerClient />
    </div>
  );
}
