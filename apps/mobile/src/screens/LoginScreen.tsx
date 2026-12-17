import * as React from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from "react-native";
import { MESSAGES_EN, type UserRole } from "@fixspin/shared";
import { getMobileConfig } from "../lib/config";
import { apiRequest } from "../lib/api-client";

type AccountMode = "person" | "shop";
type AuthAction = "login" | "signup";

export function LoginScreen({
  onSignedIn
}: {
  onSignedIn: (session: { token: string; role: UserRole; baseUrl: string }) => void;
}) {
  const cfg = getMobileConfig();
  const [serverUrl, setServerUrl] = React.useState(cfg.apiBaseUrl);
  const [showServerConfig, setShowServerConfig] = React.useState(false);
  const [action, setAction] = React.useState<AuthAction>("login");
  const [mode, setMode] = React.useState<AccountMode>("person");
  const [displayName, setDisplayName] = React.useState("");
  const [phone, setPhone] = React.useState("");
  const [shopName, setShopName] = React.useState("");
  const [identifier, setIdentifier] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [question, setQuestion] = React.useState("Loading...");
  const [challengeToken, setChallengeToken] = React.useState("");
  const [captchaAnswer, setCaptchaAnswer] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const loadCaptcha = React.useCallback(async () => {
    setCaptchaAnswer("");
    try {
      const res = await fetch(`${serverUrl.replace(/\/$/, "")}/api/captcha`);
      if (!res.ok) {
        setQuestion("Tap refresh");
        return;
      }
      const data = (await res.json()) as { question: string; challengeToken: string };
      setQuestion(data.question);
      setChallengeToken(data.challengeToken);
    } catch {
      setQuestion("Server unreachable — check Server URL");
    }
  }, [serverUrl]);

  React.useEffect(() => {
    void loadCaptcha();
  }, [loadCaptcha]);

  async function handleSubmit() {
    setError(null);
    if (!challengeToken || !captchaAnswer.trim()) {
      setError("Please solve the quick human check first.");
      return;
    }

    setBusy(true);
    try {
      const normalizedBase = serverUrl.trim().replace(/\/$/, "");
      if (action === "login") {
        const data = await apiRequest<{ token: string; role: UserRole }>({
          baseUrl: normalizedBase,
          path: "/api/auth/login",
          method: "POST",
          body: {
            identifier: identifier.trim(),
            password,
            mode,
            challengeToken,
            answer: captchaAnswer.trim()
          }
        });
        onSignedIn({ token: data.token, role: data.role, baseUrl: normalizedBase });
      } else {
        const data = await apiRequest<{ token: string; role: UserRole }>({
          baseUrl: normalizedBase,
          path: "/api/auth/signup",
          method: "POST",
          body: {
            displayName: displayName.trim(),
            phone: phone.trim(),
            email: identifier.trim(),
            password,
            accountType: mode,
            ...(mode === "shop" ? { shopName: shopName.trim() } : {}),
            challengeToken,
            answer: captchaAnswer.trim()
          }
        });
        onSignedIn({ token: data.token, role: data.role, baseUrl: normalizedBase });
      }
    } catch (e) {
      void loadCaptcha();
      setError(e instanceof Error ? e.message : "Authentication failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView contentContainerStyle={styles.container}>
      <Text style={styles.title}>{MESSAGES_EN.brandName}</Text>
      <Text style={styles.subtitle}>{MESSAGES_EN.tagline}</Text>

      <View style={styles.modeRow}>
        <TouchableOpacity
          style={[styles.modeButton, action === "login" && styles.modeSelected]}
          onPress={() => setAction("login")}
        >
          <Text style={[styles.modeText, action === "login" && styles.modeTextSelected]}>
            Sign in
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.modeButton, action === "signup" && styles.modeSelected]}
          onPress={() => setAction("signup")}
        >
          <Text style={[styles.modeText, action === "signup" && styles.modeTextSelected]}>
            Create account
          </Text>
        </TouchableOpacity>
      </View>

      <View style={styles.form}>
        <Text style={styles.label}>Account type</Text>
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
                {value === "person" ? "Person (Personal)" : "Shop / Technician"}
              </Text>
            </TouchableOpacity>
          ))}
        </View>

        {error ? <Text style={styles.errorText}>{error}</Text> : null}

        {action === "signup" ? (
          <>
            <Text style={styles.label}>Your name</Text>
            <TextInput
              style={styles.input}
              placeholder="Adarsh Kumar"
              value={displayName}
              onChangeText={setDisplayName}
            />
            <Text style={styles.label}>Mobile number</Text>
            <TextInput
              style={styles.input}
              keyboardType="phone-pad"
              placeholder="9876543210"
              value={phone}
              onChangeText={setPhone}
            />
            {mode === "shop" ? (
              <>
                <Text style={styles.label}>Shop name</Text>
                <TextInput
                  style={styles.input}
                  placeholder="FixLab Bengaluru"
                  value={shopName}
                  onChangeText={setShopName}
                />
              </>
            ) : null}
          </>
        ) : null}

        <Text style={styles.label}>
          {action === "login" ? "Mobile number or Email" : "Email"}
        </Text>
        <TextInput
          style={styles.input}
          autoCapitalize="none"
          autoComplete={action === "login" ? "username" : "email"}
          keyboardType={action === "login" ? "default" : "email-address"}
          placeholder={action === "login" ? "9876543210 or you@example.com" : "you@example.com"}
          value={identifier}
          onChangeText={setIdentifier}
          accessibilityLabel={action === "login" ? "Mobile number or Email" : "Email"}
        />

        <Text style={styles.label}>Password</Text>
        <TextInput
          style={styles.input}
          secureTextEntry
          autoComplete={action === "login" ? "current-password" : "new-password"}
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
          onPress={() => void handleSubmit()}
          disabled={busy}
          accessibilityRole="button"
        >
          <Text style={styles.buttonText}>
            {busy
              ? "Please wait..."
              : action === "login"
                ? "Sign in"
                : "Create account"}
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          onPress={() => setShowServerConfig((v) => !v)}
          style={styles.serverToggle}
        >
          <Text style={styles.refreshText}>
            {showServerConfig ? "Hide Server URL" : `Server: ${serverUrl}`}
          </Text>
        </TouchableOpacity>
        {showServerConfig ? (
          <View style={styles.captchaBox}>
            <Text style={styles.label}>FixSpin API URL (use LAN IP on physical phone)</Text>
            <TextInput
              style={styles.input}
              autoCapitalize="none"
              autoCorrect={false}
              value={serverUrl}
              onChangeText={setServerUrl}
            />
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { gap: 12, paddingBottom: 24 },
  title: { fontSize: 24, fontWeight: "700", color: "#0f172a" },
  subtitle: { fontSize: 14, color: "#475569" },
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
  modeText: { color: "#334155", fontWeight: "600", fontSize: 12 },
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
  errorText: { color: "#b91c1c", fontSize: 13 },
  serverToggle: { alignItems: "center", paddingTop: 6 }
});
