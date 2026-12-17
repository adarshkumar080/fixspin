import * as React from "react";
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import type { DeviceCategory } from "@fixspin/shared";
import { apiRequest, validateDeviceRegistrationForMobile } from "../lib/api-client";
import { getMobileConfig } from "../lib/config";

export function RegisterDeviceScreen({
  accessToken,
  baseUrl,
  prefillIdentifier,
  prefillModelNumber,
  onRegistered
}: {
  accessToken: string;
  baseUrl?: string;
  prefillIdentifier?: string;
  prefillModelNumber?: string;
  onRegistered: (fixspinId: string) => void;
}) {
  const cfg = getMobileConfig();
  const resolvedBase = baseUrl ?? cfg.apiBaseUrl;
  const [category, setCategory] = React.useState<DeviceCategory>("smartphone");
  const [brand, setBrand] = React.useState("");
  const [model, setModel] = React.useState("");
  const [modelNumber, setModelNumber] = React.useState(prefillModelNumber ?? "");
  const [identifier, setIdentifier] = React.useState(prefillIdentifier ?? "");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function handleSubmit() {
    setError(null);
    const payload = {
      category,
      brand: brand.trim(),
      model: model.trim(),
      ...(modelNumber.trim() ? { modelNumber: modelNumber.trim() } : {}),
      ...(identifier.trim()
        ? { identifiers: [{ identifierType: "imei" as const, value: identifier.trim() }] }
        : {})
    };
    const checked = validateDeviceRegistrationForMobile(payload);
    if (!checked.success) {
      setError(checked.error.issues[0]?.message ?? "Validation error.");
      return;
    }

    setBusy(true);
    try {
      const res = await apiRequest<{ fixspinId: string }>({
        baseUrl: resolvedBase,
        path: "/api/devices",
        method: "POST",
        accessToken,
        body: checked.data,
        idempotencyKey: `mob-${Date.now()}-${Math.random().toString(36).slice(2)}`
      });
      onRegistered(res.fixspinId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not register device.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Register Device</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.row}>
        {(["smartphone", "laptop", "tablet"] as const).map((cat) => (
          <TouchableOpacity
            key={cat}
            style={[styles.chip, category === cat && styles.chipActive]}
            onPress={() => setCategory(cat)}
          >
            <Text style={[styles.chipText, category === cat && styles.chipTextActive]}>{cat}</Text>
          </TouchableOpacity>
        ))}
      </View>

      <TextInput style={styles.input} placeholder="Brand (e.g. Nothing)" value={brand} onChangeText={setBrand} />
      <TextInput style={styles.input} placeholder="Model (e.g. Phone 2)" value={model} onChangeText={setModel} />
      <TextInput style={styles.input} placeholder="Model number (optional)" value={modelNumber} onChangeText={setModelNumber} />
      <TextInput
        style={styles.input}
        placeholder="IMEI or Serial (optional, encrypted at rest)"
        value={identifier}
        onChangeText={setIdentifier}
      />

      <TouchableOpacity style={styles.btn} onPress={handleSubmit} disabled={busy}>
        <Text style={styles.btnText}>{busy ? "Registering..." : "Register device"}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10 },
  title: { fontSize: 20, fontWeight: "700", color: "#0f172a" },
  row: { flexDirection: "row", gap: 8 },
  chip: { borderWidth: 1, borderColor: "#cbd5e1", borderRadius: 16, paddingHorizontal: 12, paddingVertical: 6 },
  chipActive: { backgroundColor: "#0f766e", borderColor: "#0f766e" },
  chipText: { fontSize: 12, color: "#0f172a" },
  chipTextActive: { color: "#fff", fontWeight: "700" },
  input: { borderWidth: 1, borderColor: "#cbd5e1", borderRadius: 6, padding: 10, backgroundColor: "#fff" },
  btn: { backgroundColor: "#0f766e", padding: 12, borderRadius: 6, alignItems: "center" },
  btnText: { color: "#fff", fontWeight: "700" },
  error: { color: "#b91c1c", fontSize: 13 }
});
