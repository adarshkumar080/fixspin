import * as React from "react";
import { SafeAreaView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { LoginScreen } from "./src/screens/LoginScreen";
import { DevicesScreen } from "./src/screens/DevicesScreen";
import { RegisterDeviceScreen } from "./src/screens/RegisterDeviceScreen";
import { PassportScreen } from "./src/screens/PassportScreen";
import { ScannerScreen } from "./src/screens/ScannerScreen";
import { RepairsScreen } from "./src/screens/RepairsScreen";

type Tab = "devices" | "register" | "passport" | "scanner" | "repairs";

export default function App() {
  const [token, setToken] = React.useState<string | null>(null);
  const [tab, setTab] = React.useState<Tab>("devices");
  const [selectedFsid, setSelectedFsid] = React.useState<string | null>(null);
  const [prefill, setPrefill] = React.useState<{ identifier?: string; modelNumber?: string }>({});

  return (
    <SafeAreaView style={styles.root}>
      {!token ? (
        <View style={styles.content}>
          <LoginScreen onSignedIn={(t) => setToken(t)} />
        </View>
      ) : (
        <>
          <View style={styles.nav}>
            {(["devices", "scanner", "repairs", "register"] as const).map((t) => (
              <TouchableOpacity
                key={t}
                style={[styles.navItem, tab === t && styles.navActive]}
                onPress={() => setTab(t)}
              >
                <Text style={[styles.navText, tab === t && styles.navTextActive]}>{t}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <View style={styles.content}>
            {tab === "devices" ? (
              <DevicesScreen
                accessToken={token}
                onSelectDevice={(fsid) => {
                  setSelectedFsid(fsid);
                  setTab("passport");
                }}
                onRegisterNew={() => setTab("register")}
              />
            ) : tab === "register" ? (
              <RegisterDeviceScreen
                accessToken={token}
                {...(prefill.identifier !== undefined ? { prefillIdentifier: prefill.identifier } : {})}
                {...(prefill.modelNumber !== undefined ? { prefillModelNumber: prefill.modelNumber } : {})}
                onRegistered={(fsid) => {
                  setSelectedFsid(fsid);
                  setTab("passport");
                }}
              />
            ) : tab === "passport" && selectedFsid ? (
              <PassportScreen accessToken={token} fixspinId={selectedFsid} />
            ) : tab === "scanner" ? (
              <ScannerScreen
                onOpenPassport={(fsid) => {
                  setSelectedFsid(fsid);
                  setTab("passport");
                }}
                onPrefillRegister={(opts) => {
                  setPrefill(opts);
                  setTab("register");
                }}
              />
            ) : (
              <RepairsScreen accessToken={token} />
            )}
          </View>
        </>
      )}
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#f8fafc" },
  nav: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#fff",
    padding: 8,
    gap: 8
  },
  navItem: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6 },
  navActive: { backgroundColor: "#0f766e" },
  navText: { fontSize: 13, fontWeight: "600", color: "#334155", textTransform: "capitalize" },
  navTextActive: { color: "#fff" },
  content: { flex: 1, padding: 16 }
});
