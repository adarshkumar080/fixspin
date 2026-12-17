import * as React from "react";
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from "react-native";
import { MESSAGES_EN } from "@fixspin/shared";
import { getMobileConfig } from "../lib/config";
import { getMobileSupabase } from "../lib/api-client";

type LoginMode = "person" | "shop";

export function LoginScreen({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const cfg = getMobileConfig();
  const [mode, setMode] = React.useState<LoginMode>("person");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [question, setQuestion] = React.useState("Loading...");
  const [challengeToken, setChallengeToken] = React.useState("");
  const [captchaAnswer, setCaptchaAnswer] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const loadCaptcha = React.useCallback(async () => {
    setCaptchaAnswer("");
    try {
      const res = await fetch(`${cfg.apiBaseUrl.replace(/\/$/, "")}/api/captcha`);
      if (!res.ok) return;
      const data = (await res.json()) as { question: string; challengeToken: string };
      setQuestion(data.question);
      setChallengeToken(data.challengeToken);
    } catch {
      setQuestion("Tap refresh");
    }
  }, [cfg.apiBaseUrl]);

  React.useEffect(() => {
    if (cfg.configured) {
      void loadCaptcha();
    }
  }, [cfg.configured, loadCaptcha]);

  async function handleLogin() {
    const supabase = getMobileSupabase();
    if (!supabase) return;
    setError(null);
    if (!challengeToken || !captchaAnswer.trim()) {
      setError("Please solve the quick human check before signing in.");
      return;
    }

    setBusy(true);
    try {
      const verifyRes = await fetch(`${cfg.apiBaseUrl.replace(/\/$/, "")}/api/captcha`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challengeToken, answer: captchaAnswer.trim() })
      });
      if (!verifyRes.ok) {
        const body = (await verifyRes.json().catch(() => ({}))) as {
          error?: { message?: string };
        };
        setError(body.error?.message ?? "Incorrect verification answer.");
        void loadCaptcha();
        return;
      }

      const { data, error: err } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password
      });
      void loadCaptcha();

      if (err || !data.session?.access_token || !data.user) {
        setError(err?.message || "Invalid email or password.");
        return;
      }

      if (mode === "shop") {
        const { data: membership, error: membershipError } = await supabase
          .from("business_members")
          .select("id")
          .eq("user_id", data.user.id)
          .eq("status", "active")
          .limit(1)
          .maybeSingle();
        if (membershipError || !membership) {
          setError("This account doesn't have active shop access.");
          return;
        }
      }

      onSignedIn(data.session.access_token);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={styles.container}>
      <Text style={styles.title}>{MESSAGES_EN.brandName}</Text>
      <Text style={styles.subtitle}>{MESSAGES_EN.tagline}</Text>

      {!cfg.configured ? (
        <View style={styles.warningBox}>
          <Text style={styles.warningTitle}>Setup required</Text>
          <Text style={styles.warningText}>
            Set EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY, and EXPO_PUBLIC_API_URL
            to sign in from mobile.
          </Text>
        </View>
      ) : (
        <View style={styles.form}>
          <Text style={styles.label}>Continue as</Text>
          <View style={styles.modeRow}>
            {(["person", "shop"] as const).map((value) => (
              <TouchableOpacity
                key={value}
                style={[styles.modeButton, mode === value && styles.modeSelected]}
                onPress={() => setMode(value)}
                accessibilityRole="button"
                accessibilityState={{ selected: mode === value }}
              >
                <Text style={[styles.modeText, mode === value && styles.modeTextSelected]}>
                  {value === "person" ? "Person" : "Shop"}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          {error ? <Text style={styles.errorText}>{error}</Text> : null}
          <Text style={styles.label}>Email</Text>
          <TextInput
            style={styles.input}
            autoCapitalize="none"
            autoComplete="email"
            keyboardType="email-address"
            value={email}
            onChangeText={setEmail}
            accessibilityLabel="Email"
          />
          <Text style={styles.label}>Password</Text>
          <TextInput
            style={styles.input}
            secureTextEntry
            autoComplete="current-password"
            value={password}
            onChangeText={setPassword}
            accessibilityLabel="Password"
          />
          <View style={styles.captchaBox}>
            <View style={styles.captchaHeader}>
              <Text style={styles.label}>Human check: {question}</Text>
              <TouchableOpacity onPress={() => void loadCaptcha()}>
                <Text style={styles.refreshText}>Refresh</Text>
              </TouchableOpacity>
            </View>
            <TextInput
              style={styles.input}
              keyboardType="number-pad"
              placeholder="Answer"
              value={captchaAnswer}
              onChangeText={setCaptchaAnswer}
              accessibilityLabel="Human check answer"
            />
          </View>
          <TouchableOpacity
            style={styles.button}
            onPress={handleLogin}
            disabled={busy}
            accessibilityRole="button"
          >
            <Text style={styles.buttonText}>{busy ? "Signing in..." : "Sign in"}</Text>
          </TouchableOpacity>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12 },
  title: { fontSize: 24, fontWeight: "700", color: "#0f172a" },
  subtitle: { fontSize: 14, color: "#475569" },
  warningBox: {
    borderWidth: 1,
    borderColor: "#fcd34d",
    backgroundColor: "#fffbeb",
    padding: 12,
    borderRadius: 8
  },
  warningTitle: { fontWeight: "700", color: "#78350f", marginBottom: 4 },
  warningText: { fontSize: 13, color: "#78350f" },
  form: { gap: 10 },
  modeRow: { flexDirection: "row", gap: 8 },
  modeButton: {
    flex: 1,
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 6,
    padding: 10,
    alignItems: "center",
    backgroundColor: "#fff"
  },
  modeSelected: { borderColor: "#0f766e", backgroundColor: "#f0fdfa" },
  modeText: { color: "#334155", fontWeight: "600" },
  modeTextSelected: { color: "#115e59" },
  label: { fontSize: 13, fontWeight: "600", color: "#1e293b" },
  input: {
    borderWidth: 1,
    borderColor: "#cbd5e1",
    borderRadius: 6,
    padding: 10,
    backgroundColor: "#ffffff"
  },
  captchaBox: {
    borderWidth: 1,
    borderColor: "#e2e8f0",
    backgroundColor: "#f8fafc",
    borderRadius: 8,
    padding: 10,
    gap: 6
  },
  captchaHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center"
  },
  refreshText: { color: "#0f766e", fontSize: 12, fontWeight: "600" },
  button: {
    backgroundColor: "#0f766e",
    padding: 12,
    borderRadius: 6,
    alignItems: "center",
    marginTop: 6
  },
  buttonText: { color: "#ffffff", fontWeight: "700" },
  errorText: { color: "#b91c1c", fontSize: 13 }
});
