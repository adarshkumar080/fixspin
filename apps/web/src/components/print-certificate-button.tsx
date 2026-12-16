"use client";

import { Button } from "@/components/ui/primitives";

export function PrintCertificateButton() {
  return (
    <Button type="button" onClick={() => window.print()}>
      Print / Save as PDF
    </Button>
  );
}
