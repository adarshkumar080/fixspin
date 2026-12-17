import * as React from "react";
import { FlatList, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import {
  REPAIR_STATUS_LABELS,
  formatCurrencyPaise,
  type RepairStatus,
  type UserRole
} from "@fixspin/shared";
import { apiRequest } from "../lib/api-client";
import { getMobileConfig } from "../lib/config";

interface MobileRepairItem {
  id: string;
  status: string;
  intake_notes: string;
  devices: { fixspin_id: string; brand: string; model: string } | null;
}

interface MobileRepairDetail {
  job: { id: string; status: string; intake_notes: string; diagnosis_notes: string | null };
  estimates: Array<{
    id: string;
    version: number;
    total_amount_paise: number;
    currency: string;
    status: string;
  }>;
  record: { summary: string; work_performed: string; total_amount_paise: number; currency: string } | null;
}

export function RepairsScreen({
  accessToken,
  baseUrl,
  userRole,
  onRegisterNew,
  onScanQr
}: {
  accessToken: string;
  baseUrl?: string;
  userRole: UserRole;
  onRegisterNew: () => void;
  onScanQr: () => void;
}) {
  const cfg = getMobileConfig();
  const resolvedBase = baseUrl ?? cfg.apiBaseUrl;
  const isShopUser =
    userRole === "technician" || userRole === "shop_admin" || userRole === "platform_admin";

  const [hasDevices, setHasDevices] = React.useState<boolean | null>(isShopUser ? true : null);
  const [jobs, setJobs] = React.useState<MobileRepairItem[]>([]);
  const [selected, setSelected] = React.useState<MobileRepairDetail | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const loadJobs = React.useCallback(async () => {
    setError(null);
    try {
      if (!isShopUser) {
        const devRes = await apiRequest<{ items: Array<{ id: string }> }>({
          baseUrl: resolvedBase,
          path: "/api/devices",
          accessToken
        });
        const anyDev = (devRes.items ?? []).length > 0;
        setHasDevices(anyDev);
        if (!anyDev) {
          setJobs([]);
          return;
        }
      }
      const res = await apiRequest<{ items: MobileRepairItem[] }>({
        baseUrl: resolvedBase,
        path: "/api/repairs",
        accessToken
      });
      setJobs(res.items ?? []);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load repair history.");
    }
  }, [accessToken, isShopUser, resolvedBase]);

  React.useEffect(() => {
    void loadJobs();
  }, [loadJobs]);

  async function openJob(jobId: string) {
    setError(null);
    try {
      const detail = await apiRequest<MobileRepairDetail>({
        baseUrl: resolvedBase,
        path: `/api/repairs/${encodeURIComponent(jobId)}`,
        accessToken
      });
      setSelected(detail);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load repair record.");
    }
  }

  async function decideEstimate(
    jobId: string,
    estimateId: string,
    decision: "approve_estimate" | "reject_estimate"
  ) {
    try {
      await apiRequest({
        baseUrl: resolvedBase,
        path: `/api/repairs/${encodeURIComponent(jobId)}/transition`,
        method: "POST",
        accessToken,
        body: { action: decision, payload: { estimateId } }
      });
      await openJob(jobId);
      await loadJobs();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Action failed.");
    }
  }

  if (!isShopUser && hasDevices === false) {
    return (
      <View style={styles.container}>
        <Text style={styles.title}>Repair History</Text>
        <View style={styles.detailBox}>
          <Text style={styles.detailStatus}>No device registered yet</Text>
          <Text style={styles.muted}>
            Your device repair history, estimates, and warranties appear here once you register your
            first device.
          </Text>
          <View style={styles.row}>
            <TouchableOpacity style={styles.approveBtn} onPress={onScanQr}>
              <Text style={styles.btnText}>Scan QR Code</Text>
            </TouchableOpacity>
            <TouchableOpacity style={styles.outlineBtn} onPress={onRegisterNew}>
              <Text style={styles.outlineText}>Register Manually</Text>
            </TouchableOpacity>
          </View>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{isShopUser ? "Repair Workspace" : "Repair History"}</Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}

      {selected ? (
        <View style={styles.detailBox}>
          <Text style={styles.detailStatus}>
            Status: {REPAIR_STATUS_LABELS[selected.job.status as RepairStatus] ?? selected.job.status}
          </Text>
          <Text style={styles.body}>{selected.job.intake_notes}</Text>
          {selected.record ? (
            <View style={styles.estBox}>
              <Text style={styles.estAmount}>{selected.record.summary}</Text>
              <Text style={styles.body}>{selected.record.work_performed}</Text>
              <Text style={styles.meta}>
                Total:{" "}
                {formatCurrencyPaise(
                  selected.record.total_amount_paise,
                  selected.record.currency,
                  cfg.locale
                )}
              </Text>
            </View>
          ) : null}
          {selected.estimates
            .filter((e) => e.status === "sent")
            .map((est) => (
              <View key={est.id} style={styles.estBox}>
                <Text style={styles.estAmount}>
                  Estimate v{est.version}:{" "}
                  {formatCurrencyPaise(est.total_amount_paise, est.currency, cfg.locale)}
                </Text>
                <View style={styles.row}>
                  <TouchableOpacity
                    style={styles.approveBtn}
                    onPress={() => void decideEstimate(selected.job.id, est.id, "approve_estimate")}
                  >
                    <Text style={styles.btnText}>Approve</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.rejectBtn}
                    onPress={() => void decideEstimate(selected.job.id, est.id, "reject_estimate")}
                  >
                    <Text style={styles.btnText}>Reject</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          <TouchableOpacity onPress={() => setSelected(null)}>
            <Text style={styles.link}>Back to list</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <FlatList
          data={jobs}
          keyExtractor={(item) => item.id}
          ListEmptyComponent={
            <Text style={styles.muted}>
              {isShopUser
                ? "No repair jobs found."
                : "No repairs recorded on your devices yet."}
            </Text>
          }
          renderItem={({ item }) => (
            <TouchableOpacity style={styles.card} onPress={() => void openJob(item.id)}>
              <Text style={styles.fsid}>{item.devices?.fixspin_id ?? "Device"}</Text>
              <Text style={styles.body}>{item.intake_notes}</Text>
              <Text style={styles.meta}>
                {REPAIR_STATUS_LABELS[item.status as RepairStatus] ?? item.status}
              </Text>
            </TouchableOpacity>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10, flex: 1 },
  title: { fontSize: 20, fontWeight: "700", color: "#0f172a" },
  card: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    padding: 12,
    marginBottom: 8,
    backgroundColor: "#fff"
  },
  detailBox: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    padding: 12,
    gap: 10,
    backgroundColor: "#fff"
  },
  detailStatus: { fontWeight: "700", color: "#0f172a" },
  fsid: { fontSize: 12, fontWeight: "700", color: "#115e59" },
  body: { fontSize: 14, color: "#0f172a" },
  meta: { fontSize: 12, color: "#475569", marginTop: 4 },
  estBox: { gap: 8, padding: 10, borderRadius: 6, backgroundColor: "#f8fafc" },
  estAmount: { fontWeight: "700", color: "#0f172a" },
  row: { flexDirection: "row", gap: 8 },
  approveBtn: { backgroundColor: "#0f766e", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 6 },
  rejectBtn: { backgroundColor: "#b91c1c", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 6 },
  outlineBtn: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 6
  },
  outlineText: { color: "#0f172a", fontWeight: "700", fontSize: 12 },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 12 },
  link: { color: "#0f766e", fontWeight: "700" },
  muted: { color: "#475569" },
  error: { color: "#b91c1c" }
});
