import * as React from "react";
import { StyleSheet, Text, TextInput, TouchableOpacity, View } from "react-native";
import { apiRequest } from "../lib/api-client";
import { getMobileConfig } from "../lib/config";

export function ShopPortalScreen({
  accessToken,
  baseUrl,
  onOpenPassport
}: {
  accessToken: string;
  baseUrl?: string;
  onOpenPassport: (fixspinId: string) => void;
}) {
  const cfg = getMobileConfig();
  const resolvedBase = baseUrl ?? cfg.apiBaseUrl;
  const [fixspinId, setFixspinId] = React.useState("");
  const [accessCode, setAccessCode] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  async function handleLookup() {
    setError(null);
    setBusy(true);
    try {
      const res = await apiRequest<{ fixspinId: string }>({
        baseUrl: resolvedBase,
        path: "/api/devices/lookup",
        method: "POST",
        accessToken,
        body: {
          fixspinId: fixspinId.trim(),
          accessCode: accessCode.trim(),
          grantTarget: "self"
        }
      });
      onOpenPassport(res.fixspinId);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not open device.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Technician &amp; Shop Portal</Text>
      <Text style={styles.subtitle}>
        Enter a customer FixSpin ID and one-time owner access code to open their repair passport.
      </Text>

      {error ? <Text style={styles.error}>{error}</Text> : null}

      <TextInput
        style={styles.input}
        placeholder="FS-IN-XXXX-XXXX-C"
        autoCapitalize="characters"
        value={fixspinId}
        onChangeText={setFixspinId}
      />
      <TextInput
        style={styles.input}
        placeholder="Owner access code (e.g. ABCD-1234)"
        autoCapitalize="characters"
        value={accessCode}
        onChangeText={setAccessCode}
      />

      <TouchableOpacity
        style={styles.primaryBtn}
        onPress={() => void handleLookup()}
        disabled={busy}
      >
        <Text style={styles.primaryBtnText}>{busy ? "Opening..." : "Open Customer Device"}</Text>
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 10 },
  title: { fontSize: 20, fontWeight: "700", color: "#0f172a" },
  subtitle: { fontSize: 13, color: "#475569" },
  input: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 6,
    padding: 10,
    backgroundColor: "#fff"
  },
  primaryBtn: { backgroundColor: "#0f766e", padding: 12, borderRadius: 6, alignItems: "center" },
  primaryBtnText: { color: "#fff", fontWeight: "700" },
  error: { color: "#b91c1c", fontSize: 13 }
});
