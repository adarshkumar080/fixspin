import * as React from "react";
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { CATEGORY_LABELS, type DeviceCategory } from "@fixspin/shared";
import { apiRequest } from "../lib/api-client";
import { getMobileConfig } from "../lib/config";

interface OtpDevice {
  id: string;
  category: string;
  brand: string;
  model: string;
  status: string;
  grantId: string;
}

export function ShopPortalScreen({
  accessToken,
  baseUrl
}: {
  accessToken: string;
  baseUrl?: string;
  onOpenPassport?: (fixspinId: string) => void;
}) {
  const cfg = getMobileConfig();
  const resolvedBase = baseUrl ?? cfg.apiBaseUrl;
  const [phone, setPhone] = React.useState("");
  const [challengeId, setChallengeId] = React.useState<string | null>(null);
  const [otp, setOtp] = React.useState("");
  const [devices, setDevices] = React.useState<OtpDevice[]>([]);
  const [category, setCategory] = React.useState<string>("all");
  const [message, setMessage] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function handleRequestOtp() {
    setError(null);
    setMessage(null);
    setDevices([]);
    setCategory("all");
    setBusy(true);
    try {
      const res = await apiRequest<{ challengeId: string; message: string }>({
        baseUrl: resolvedBase,
        path: "/api/shop/mobile-lookup",
        method: "POST",
        accessToken,
        body: { action: "request_otp", phone: phone.trim() }
      });
      setChallengeId(res.challengeId);
      setMessage(res.message);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not send OTP.");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyOtp() {
    if (!challengeId) return;
    setError(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ devices: OtpDevice[] }>({
        baseUrl: resolvedBase,
        path: "/api/shop/mobile-lookup",
        method: "POST",
        accessToken,
        body: {
          action: "verify_otp",
          challengeId,
          otp: otp.trim(),
          grantTarget: "self"
        }
      });
      setDevices(res.devices ?? []);
      setChallengeId(null);
      setOtp("");
      setMessage("OTP verified. Select device category below.");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Invalid or expired OTP.");
    } finally {
      setBusy(false);
    }
  }

  const visible =
    category === "all" ? devices : devices.filter((d) => d.category === category);

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>Technician &amp; Shop Portal</Text>
      <Text style={styles.subtitle}>
        Enter only the customer&apos;s mobile number. After customer OTP verification, pick the
        category and device (FixSpin ID stays hidden).
      </Text>

      {error ? <Text style={styles.error}>{error}</Text> : null}
      {message ? <Text style={styles.success}>{message}</Text> : null}

      {!challengeId ? (
        <>
          <TextInput
            style={styles.input}
            keyboardType="phone-pad"
            placeholder="Customer mobile number (e.g. 9876543210)"
            value={phone}
            onChangeText={setPhone}
          />
          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={() => void handleRequestOtp()}
            disabled={busy}
          >
            <Text style={styles.primaryBtnText}>{busy ? "Sending..." : "Send OTP"}</Text>
          </TouchableOpacity>
        </>
      ) : (
        <>
          <TextInput
            style={styles.input}
            keyboardType="number-pad"
            placeholder="6-digit OTP from customer"
            value={otp}
            onChangeText={setOtp}
          />
          <TouchableOpacity
            style={styles.primaryBtn}
            onPress={() => void handleVerifyOtp()}
            disabled={busy}
          >
            <Text style={styles.primaryBtnText}>
              {busy ? "Verifying..." : "Verify OTP & Show Devices"}
            </Text>
          </TouchableOpacity>
        </>
      )}

      {devices.length > 0 ? (
        <View style={styles.listBox}>
          <Text style={styles.label}>Filter by category</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.chipRow}>
            {([["all", "All"], ...Object.entries(CATEGORY_LABELS)] as Array<[string, string]>).map(
              ([k, label]) => (
                <TouchableOpacity
                  key={k}
                  style={[styles.chip, category === k && styles.chipActive]}
                  onPress={() => setCategory(k)}
                >
                  <Text style={[styles.chipText, category === k && styles.chipTextActive]}>
                    {label}
                  </Text>
                </TouchableOpacity>
              )
            )}
          </ScrollView>

          {visible.map((d) => (
            <View key={d.id} style={styles.card}>
              <Text style={styles.model}>
                {d.brand} {d.model}
              </Text>
              <Text style={styles.meta}>
                {CATEGORY_LABELS[d.category as DeviceCategory] ?? d.category} • {d.status}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10, paddingBottom: 24 },
  title: { fontSize: 20, fontWeight: "700", color: "#0f172a" },
  subtitle: { fontSize: 13, color: "#475569" },
  label: { fontSize: 13, fontWeight: "700", color: "#0f172a" },
  input: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 6,
    padding: 10,
    backgroundColor: "#fff"
  },
  primaryBtn: { backgroundColor: "#0f766e", padding: 12, borderRadius: 6, alignItems: "center" },
  primaryBtnText: { color: "#fff", fontWeight: "700" },
  listBox: { gap: 8, marginTop: 8 },
  chipRow: { flexDirection: "row", marginBottom: 6 },
  chip: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 5,
    marginRight: 6,
    backgroundColor: "#fff"
  },
  chipActive: { borderColor: "#0f766e", backgroundColor: "#0f766e" },
  chipText: { fontSize: 12, color: "#334155", fontWeight: "600" },
  chipTextActive: { color: "#fff" },
  card: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 8,
    padding: 12,
    backgroundColor: "#fff"
  },
  model: { fontSize: 15, fontWeight: "700", color: "#0f172a" },
  meta: { fontSize: 12, color: "#475569", marginTop: 2 },
  success: { color: "#0f766e", fontSize: 13, fontWeight: "600" },
  error: { color: "#b91c1c", fontSize: 13 }
});
