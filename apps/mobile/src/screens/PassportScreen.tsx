import * as React from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  MESSAGES_EN,
  VERIFICATION_LABELS,
  type VerificationState
} from "@fixspin/shared";
import { apiRequest } from "../lib/api-client";
import { getMobileConfig } from "../lib/config";

interface PassportPayload {
  device: {
    fixspinId: string;
    brand: string;
    model: string;
    category: string;
    status: string;
    verificationState: string;
    identifiers: Array<{ id: string; identifierType: string; maskedValue: string }>;
  };
}

export function PassportScreen({
  accessToken,
  fixspinId
}: {
  accessToken: string;
  fixspinId: string;
}) {
  const cfg = getMobileConfig();
  const [data, setData] = React.useState<PassportPayload["device"] | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  React.useEffect(() => {
    let active = true;
    apiRequest<PassportPayload>({
      baseUrl: cfg.apiBaseUrl,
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
  }, [accessToken, cfg.apiBaseUrl, fixspinId]);

  if (error) return <Text style={styles.error}>{error}</Text>;
  if (!data) return <Text style={styles.muted}>Loading passport...</Text>;

  return (
    <View style={styles.container}>
      <Text style={styles.fsid}>{data.fixspinId}</Text>
      <Text style={styles.title}>
        {data.brand} {data.model}
      </Text>
      <Text style={styles.meta}>
        {data.category} • {data.status} •{" "}
        {VERIFICATION_LABELS[data.verificationState as VerificationState] ??
          data.verificationState}
      </Text>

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

      <Text style={styles.disclaimer}>{MESSAGES_EN.disclaimer}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10 },
  fsid: { fontWeight: "700", color: "#115e59", fontSize: 13 },
  title: { fontSize: 22, fontWeight: "700", color: "#0f172a" },
  meta: { fontSize: 13, color: "#475569" },
  box: { borderWidth: 1, borderColor: "#cbd5e1", backgroundColor: "#fff", borderRadius: 8, padding: 12, gap: 6 },
  boxTitle: { fontWeight: "700", color: "#0f172a" },
  identRow: { fontSize: 14, color: "#0f172a" },
  muted: { color: "#475569" },
  error: { color: "#b91c1c" },
  disclaimer: { fontSize: 11, color: "#475569", marginTop: 8 }
});
