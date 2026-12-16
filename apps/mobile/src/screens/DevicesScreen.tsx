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
  onSelectDevice,
  onRegisterNew
}: {
  accessToken: string;
  onSelectDevice: (fixspinId: string) => void;
  onRegisterNew: () => void;
}) {
  const cfg = getMobileConfig();
  const [devices, setDevices] = React.useState<MobileDeviceSummary[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    apiRequest<{ items: MobileDeviceSummary[] }>({
      baseUrl: cfg.apiBaseUrl,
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
  }, [accessToken, cfg.apiBaseUrl]);

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>My Devices</Text>
        <TouchableOpacity style={styles.primaryBtn} onPress={onRegisterNew}>
          <Text style={styles.primaryBtnText}>Register</Text>
        </TouchableOpacity>
      </View>

      {loading ? <Text style={styles.muted}>Loading devices...</Text> : null}
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {!loading && !error && devices.length === 0 ? (
        <Text style={styles.muted}>No devices registered yet.</Text>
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
  title: { fontSize: 20, fontWeight: "700", color: "#0f172a" },
  primaryBtn: { backgroundColor: "#0f766e", paddingHorizontal: 14, paddingVertical: 8, borderRadius: 6 },
  primaryBtnText: { color: "#fff", fontWeight: "700", fontSize: 13 },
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
