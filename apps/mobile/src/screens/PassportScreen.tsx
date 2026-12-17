import * as React from "react";
import { ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import {
  MESSAGES_EN,
  VERIFICATION_LABELS,
  type VerificationState
} from "@fixspin/shared";
import { apiRequest } from "../lib/api-client";
import { getMobileConfig } from "../lib/config";

interface PassportPayload {
  device: {
    id: string;
    fixspinId: string;
    brand: string;
    model: string;
    category: string;
    status: string;
    verificationState: string;
    accessMode: "owner" | "grant" | "platform_admin";
    identifiers: Array<{ id: string; identifierType: string; maskedValue: string }>;
  };
}

export function PassportScreen({
  accessToken,
  baseUrl,
  fixspinId
}: {
  accessToken: string;
  baseUrl?: string;
  fixspinId: string;
}) {
  const cfg = getMobileConfig();
  const resolvedBase = baseUrl ?? cfg.apiBaseUrl;
  const [data, setData] = React.useState<PassportPayload["device"] | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [accessCode, setAccessCode] = React.useState<string | null>(null);
  const [transferEmail, setTransferEmail] = React.useState("");
  const [transferMsg, setTransferMsg] = React.useState<string | null>(null);
  const [showTransfer, setShowTransfer] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    apiRequest<PassportPayload>({
      baseUrl: resolvedBase,
      path: `/api/devices/${encodeURIComponent(fixspinId)}`,
      accessToken
    })
      .then((res) => {
        if (active) setData(res.device);
      })
      .catch((e: Error) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [accessToken, resolvedBase, fixspinId]);

  async function handleIssueCode() {
    if (!data) return;
    setError(null);
    try {
      const res = await apiRequest<{ code: string }>({
        baseUrl: resolvedBase,
        path: "/api/access-codes",
        method: "POST",
        accessToken,
        body: {
          deviceId: data.id,
          scope: ["view_passport", "view_repairs", "create_repair"],
          expiresInMinutes: 60
        }
      });
      setAccessCode(res.code);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not generate code.");
    }
  }

  async function handleInitiateTransfer() {
    if (!data || !transferEmail.trim()) return;
    setTransferMsg(null);
    setError(null);
    try {
      const res = await apiRequest<{ inviteToken: string }>({
        baseUrl: resolvedBase,
        path: "/api/transfers",
        method: "POST",
        accessToken,
        body: {
          deviceId: data.id,
          toEmail: transferEmail.trim(),
          expiryDays: 7
        }
      });
      setTransferMsg(`Transfer initiated. Invite token: ${res.inviteToken}`);
      setTransferEmail("");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Transfer failed.");
    }
  }

  if (error && !data) return <Text style={styles.error}>{error}</Text>;
  if (!data) return <Text style={styles.muted}>Loading passport...</Text>;

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.fsid}>{data.fixspinId}</Text>
      <Text style={styles.title}>
        {data.brand} {data.model}
      </Text>
      <Text style={styles.meta}>
        {data.category} • {data.status} •{" "}
        {VERIFICATION_LABELS[data.verificationState as VerificationState] ??
          data.verificationState}
      </Text>
      {error ? <Text style={styles.error}>{error}</Text> : null}

      <View style={styles.box}>
        <Text style={styles.boxTitle}>Masked Identifiers</Text>
        {data.identifiers.length === 0 ? (
          <Text style={styles.muted}>None recorded.</Text>
        ) : (
          data.identifiers.map((ident) => (
            <Text key={ident.id} style={styles.identRow}>
              {ident.identifierType.toUpperCase()}: {ident.maskedValue}
            </Text>
          ))
        )}
      </View>

      {data.accessMode === "owner" ? (
        <View style={styles.box}>
          <Text style={styles.boxTitle}>Owner Actions</Text>
          <TouchableOpacity style={styles.primaryBtn} onPress={() => void handleIssueCode()}>
            <Text style={styles.primaryBtnText}>Generate Technician Access Code</Text>
          </TouchableOpacity>
          {accessCode ? (
            <Text style={styles.codeBox}>One-time code (60 min): {accessCode}</Text>
          ) : null}

          <TouchableOpacity
            style={styles.secondaryBtn}
            onPress={() => setShowTransfer((v) => !v)}
          >
            <Text style={styles.secondaryBtnText}>
              {showTransfer ? "Hide Ownership Transfer" : "Transfer Ownership"}
            </Text>
          </TouchableOpacity>
          {showTransfer ? (
            <View style={styles.transferForm}>
              <TextInput
                style={styles.input}
                autoCapitalize="none"
                keyboardType="email-address"
                placeholder="Buyer email address"
                value={transferEmail}
                onChangeText={setTransferEmail}
              />
              <TouchableOpacity
                style={styles.primaryBtn}
                onPress={() => void handleInitiateTransfer()}
              >
                <Text style={styles.primaryBtnText}>Send Transfer Invite</Text>
              </TouchableOpacity>
              {transferMsg ? <Text style={styles.codeBox}>{transferMsg}</Text> : null}
            </View>
          ) : null}
        </View>
      ) : null}

      <Text style={styles.disclaimer}>{MESSAGES_EN.disclaimer}</Text>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10, paddingBottom: 24 },
  fsid: { fontWeight: "700", color: "#115e59", fontSize: 13 },
  title: { fontSize: 22, fontWeight: "700", color: "#0f172a" },
  meta: { fontSize: 13, color: "#475569" },
  box: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#fff",
    borderRadius: 8,
    padding: 12,
    gap: 8
  },
  boxTitle: { fontWeight: "700", color: "#0f172a" },
  identRow: { fontSize: 14, color: "#0f172a" },
  primaryBtn: { backgroundColor: "#0f766e", padding: 10, borderRadius: 6, alignItems: "center" },
  primaryBtnText: { color: "#fff", fontWeight: "700", fontSize: 13 },
  secondaryBtn: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    padding: 10,
    borderRadius: 6,
    alignItems: "center",
    backgroundColor: "#f8fafc"
  },
  secondaryBtnText: { color: "#0f172a", fontWeight: "600", fontSize: 13 },
  codeBox: { fontFamily: "monospace", fontSize: 13, fontWeight: "700", color: "#115e59" },
  transferForm: { gap: 8, marginTop: 4 },
  input: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 6,
    padding: 9,
    backgroundColor: "#fff"
  },
  muted: { color: "#475569" },
  error: { color: "#b91c1c" },
  disclaimer: { fontSize: 11, color: "#475569", marginTop: 8 }
});
