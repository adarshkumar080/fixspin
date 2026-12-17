import * as React from "react";
import { FlatList, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import {
  CATEGORY_LABELS,
  DEVICE_STATUS_LABELS,
  type DeviceCategory,
  type DeviceStatus
} from "@fixspin/shared";
import { apiRequest } from "../lib/api-client";
import { getMobileConfig } from "../lib/config";

export interface MobileDeviceSummary {
  id: string;
  fixspinId: string;
  category: string;
  brand: string;
  model: string;
  status: string;
}

export function DevicesScreen({
  accessToken,
  baseUrl,
  onSelectDevice,
  onRegisterNew,
  onScanQr
}: {
  accessToken: string;
  baseUrl?: string;
  onSelectDevice: (fixspinId: string) => void;
  onRegisterNew: () => void;
  onScanQr: () => void;
}) {
  const cfg = getMobileConfig();
  const resolvedBase = baseUrl ?? cfg.apiBaseUrl;
  const [devices, setDevices] = React.useState<MobileDeviceSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    apiRequest<{ items: MobileDeviceSummary[] }>({
      baseUrl: resolvedBase,
      path: "/api/devices",
      accessToken
    })
      .then((res) => {
        if (active) setDevices(res.items ?? []);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [accessToken, resolvedBase]);

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>My Devices</Text>
        {devices.length > 0 ? (
          <View style={styles.headerActions}>
            <TouchableOpacity style={styles.outlineBtn} onPress={onScanQr}>
              <Text style={styles.outlineBtnText}>Scan QR</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.primaryBtn} onPress={onRegisterNew}>
              <Text style={styles.primaryBtnText}>Register</Text>
            </TouchableOpacity>
          </View>
        ) : null}
      </View>

      {loading ? <Text style={styles.muted}>Loading devices...</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {!loading && !error && devices.length === 0 ? (
        <View style={styles.emptyBox}>
          <Text style={styles.emptyTitle}>No device registered yet</Text>
          <Text style={styles.muted}>
            Add your phone, laptop, or gadget using a QR scan or manual registration.
          </Text>
          <TouchableOpacity style={styles.optionPrimary} onPress={onScanQr}>
            <Text style={styles.optionPrimaryTitle}>Scan the QR Code</Text>
            <Text style={styles.optionPrimarySub}>
              Use camera to scan a FixSpin QR label or barcode
            </Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.optionSecondary} onPress={onRegisterNew}>
            <Text style={styles.optionSecondaryTitle}>Register Manually</Text>
            <Text style={styles.optionSecondarySub}>
              Enter brand, model, and serial/IMEI details
            </Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={devices}
          keyExtractor={(item) => item.id}
          renderItem={({ item }) => (
            <TouchableOpacity
              style={styles.card}
              onPress={() => onSelectDevice(item.fixspinId)}
            >
              <Text style={styles.fsid}>{item.fixspinId}</Text>
              <Text style={styles.model}>
                {item.brand} {item.model}
              </Text>
              <Text style={styles.meta}>
                {CATEGORY_LABELS[item.category as DeviceCategory] ?? item.category} •{" "}
                {DEVICE_STATUS_LABELS[item.status as DeviceStatus] ?? item.status}
              </Text>
            </TouchableOpacity>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12, flex: 1 },
  headerRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  headerActions: { flexDirection: "row", gap: 8 },
  title: { fontSize: 20, fontWeight: "700", color: "#0f172a" },
  primaryBtn: { backgroundColor: "#0f766e", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 6 },
  primaryBtnText: { color: "#fff", fontWeight: "700", fontSize: 13 },
  outlineBtn: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#fff",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6
  },
  outlineBtnText: { color: "#0f172a", fontWeight: "600", fontSize: 13 },
  emptyBox: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#fff",
    borderRadius: 10,
    padding: 16,
    gap: 12
  },
  emptyTitle: { fontSize: 17, fontWeight: "700", color: "#0f172a" },
  optionPrimary: {
    backgroundColor: "#0f766e",
    borderRadius: 8,
    padding: 14,
    gap: 2
  },
  optionPrimaryTitle: { color: "#fff", fontWeight: "700", fontSize: 15 },
  optionPrimarySub: { color: "#ccfbf1", fontSize: 12 },
  optionSecondary: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#f8fafc",
    borderRadius: 8,
    padding: 14,
    gap: 2
  },
  optionSecondaryTitle: { color: "#0f172a", fontWeight: "700", fontSize: 15 },
  optionSecondarySub: { color: "#475569", fontSize: 12 },
  card: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#fff",
    borderRadius: 8,
    padding: 12,
    marginBottom: 10
  },
  fsid: { fontSize: 12, fontWeight: "700", color: "#115e59" },
  model: { fontSize: 16, fontWeight: "600", color: "#0f172a", marginTop: 2 },
  meta: { fontSize: 12, color: "#475569", marginTop: 4 },
  muted: { color: "#475569", fontSize: 14 },
  error: { color: "#b91c1c", fontSize: 14 }
});
