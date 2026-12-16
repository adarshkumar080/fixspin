import * as React from "react";
import {
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View
} from "react-native";
import { WebView, type WebViewMessageEvent } from "react-native-webview";
import { MESSAGES_EN } from "@fixspin/shared";
import { getMobileConfig } from "../lib/config";
import { getMobileSupabase } from "../lib/api-client";

type LoginMode = "person" | "shop";

function createTurnstileHtml(siteKey: string): string {
  return `<!doctype html>
<html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head>
<body style="margin:0;padding:4px;font-family:system-ui">
<div id="captcha"></div>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" async defer></script>
<script>
  const siteKey = ${JSON.stringify(siteKey)};
  function renderCaptcha() {
    if (!window.turnstile) { setTimeout(renderCaptcha, 200); return; }
    window.turnstile.render("#captcha", {
      sitekey: siteKey,
      callback: token => window.ReactNativeWebView.postMessage(JSON.stringify({token})),
      "expired-callback": () => window.ReactNativeWebView.postMessage(JSON.stringify({token: null})),
      "error-callback": () => window.ReactNativeWebView.postMessage(JSON.stringify({token: null}))
    });
  }
  renderCaptcha();
</script>
</body></html>`;
}

export function LoginScreen({ onSignedIn }: { onSignedIn: (token: string) => void }) {
  const cfg = getMobileConfig();
  const [mode, setMode] = React.useState<LoginMode>("person");
  const [email, setEmail] = React.useState("");
  const [password, setPassword] = React.useState("");
  const [captchaToken, setCaptchaToken] = React.useState<string | null>(null);
  const [captchaResetKey, setCaptchaResetKey] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  function handleCaptchaMessage(event: WebViewMessageEvent) {
    try {
      const message = JSON.parse(event.nativeEvent.data) as { token?: unknown };
      setCaptchaToken(typeof message.token === "string" ? message.token : null);
    } catch {
      setCaptchaToken(null);
    }
  }

  async function handleLogin() {
    const supabase = getMobileSupabase();
    if (!supabase) return;
    setError(null);
    if (!cfg.turnstileSiteKey || !captchaToken) {
      setError("Complete the CAPTCHA verification before signing in.");
      return;
    }
    setBusy(true);
    try {
      const { data, error: err } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
        options: { captchaToken }
      });
      setCaptchaToken(null);
      if (err || !data.session?.access_token || !data.user) {
        setError("Invalid email or password, or CAPTCHA verification failed.");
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
      setCaptchaResetKey((value) => value + 1);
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
            Set EXPO_PUBLIC_SUPABASE_URL, EXPO_PUBLIC_SUPABASE_ANON_KEY,
            EXPO_PUBLIC_API_URL, and EXPO_PUBLIC_TURNSTILE_SITE_KEY to sign in from mobile.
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
          {cfg.turnstileSiteKey ? (
            <WebView
              key={captchaResetKey}
              source={{ html: createTurnstileHtml(cfg.turnstileSiteKey), baseUrl: cfg.appUrl }}
              originWhitelist={["*"]}
              onShouldStartLoadWithRequest={(request) =>
                request.url === "about:blank" ||
                request.url.startsWith("https://challenges.cloudflare.com/")
              }
              onMessage={handleCaptchaMessage}
              javaScriptEnabled
              domStorageEnabled
              scrollEnabled={false}
              style={styles.captcha}
              accessibilityLabel="CAPTCHA verification"
            />
          ) : (
            <Text style={styles.warningText}>Turnstile CAPTCHA is not configured.</Text>
          )}
          <TouchableOpacity
            style={styles.button}
            onPress={handleLogin}
            disabled={busy || !cfg.turnstileSiteKey}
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
  captcha: { height: 72, backgroundColor: "transparent" },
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
