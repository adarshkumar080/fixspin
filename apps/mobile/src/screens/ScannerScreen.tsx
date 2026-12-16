import * as React from "react";
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import {
  classifyScannedPayload,
  type ScannedPayloadClassification
} from "@fixspin/shared";

export function ScannerScreen({
  onOpenPassport,
  onPrefillRegister
}: {
  onOpenPassport: (fixspinId: string) => void;
  onPrefillRegister: (opts: { identifier?: string; modelNumber?: string }) => void;
}) {
  const [permission, requestPermission] = useCameraPermissions();
  const [manual, setManual] = React.useState("");
  const [result, setResult] = React.useState<ScannedPayloadClassification | null>(null);
  const [scanning, setScanning] = React.useState(false);

  function handlePayload(raw: string) {
    setScanning(false);
    setResult(classifyScannedPayload(raw));
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>QR &amp; Barcode Scanner</Text>
      <Text style={styles.subtitle}>
        Scanned payloads are validated locally; URLs are blocked and never auto-opened.
      </Text>

      {!permission?.granted ? (
        <TouchableOpacity style={styles.secondaryBtn} onPress={() => void requestPermission()}>
          <Text style={styles.secondaryText}>Enable camera permission</Text>
        </TouchableOpacity>
      ) : scanning ? (
        <View style={styles.cameraBox}>
          <CameraView
            style={styles.camera}
            onBarcodeScanned={({ data }) => handlePayload(data)}
          />
          <TouchableOpacity style={styles.secondaryBtn} onPress={() => setScanning(false)}>
            <Text style={styles.secondaryText}>Stop camera</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <TouchableOpacity style={styles.primaryBtn} onPress={() => setScanning(true)}>
          <Text style={styles.primaryText}>Start camera scan</Text>
        </TouchableOpacity>
      )}

      <Text style={styles.label}>Manual Entry (always available)</Text>
      <TextInput
        style={styles.input}
        placeholder="FS-IN-XXXX-XXXX-C or barcode"
        value={manual}
        onChangeText={setManual}
      />
      <TouchableOpacity style={styles.primaryBtn} onPress={() => handlePayload(manual)}>
        <Text style={styles.primaryText}>Validate input</Text>
      </TouchableOpacity>

      {result ? (
        <View style={styles.resultBox}>
          {result.kind === "fixspin_id" ? (
            <TouchableOpacity onPress={() => onOpenPassport(result.fixspinId)}>
              <Text style={styles.link}>Valid FixSpin ID: {result.fixspinId} (Tap to open)</Text>
            </TouchableOpacity>
          ) : result.kind === "untrusted_url" ? (
            <Text style={styles.error}>{result.reason}</Text>
          ) : result.kind === "invalid_fixspin_id" ? (
            <Text style={styles.error}>{result.reason}</Text>
          ) : result.kind === "barcode_identifier" ? (
            <TouchableOpacity onPress={() => onPrefillRegister({ identifier: result.value })}>
              <Text style={styles.link}>Barcode {result.value} — Tap to prefill registration</Text>
            </TouchableOpacity>
          ) : result.kind === "model_code" ? (
            <TouchableOpacity onPress={() => onPrefillRegister({ modelNumber: result.value })}>
              <Text style={styles.link}>Model code {result.value} — Tap to prefill</Text>
            </TouchableOpacity>
          ) : (
            <Text style={styles.subtitle}>Plain text: {result.value}</Text>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10 },
  title: { fontSize: 20, fontWeight: "700", color: "#0f172a" },
  subtitle: { fontSize: 13, color: "#475569" },
  label: { fontSize: 13, fontWeight: "600", color: "#1e293b", marginTop: 6 },
  input: { borderWidth: 1, borderColor: "#cbd5e1", borderRadius: 6, padding: 10, backgroundColor: "#fff" },
  primaryBtn: { backgroundColor: "#0f766e", padding: 12, borderRadius: 6, alignItems: "center" },
  primaryText: { color: "#fff", fontWeight: "700" },
  secondaryBtn: { borderWidth: 1, borderColor: "#cbd5e1", padding: 10, borderRadius: 6, alignItems: "center", backgroundColor: "#fff" },
  secondaryText: { color: "#0f172a", fontWeight: "600" },
  cameraBox: { height: 220, gap: 8 },
  camera: { flex: 1, borderRadius: 8, overflow: "hidden" },
  resultBox: { borderWidth: 1, borderColor: "#cbd5e1", borderRadius: 8, padding: 12, backgroundColor: "#fff" },
  link: { color: "#0f766e", fontWeight: "700" },
  error: { color: "#b91c1c", fontWeight: "600" }
});
