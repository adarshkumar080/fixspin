import * as React from "react";
import { SafeAreaView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import type { UserRole } from "@fixspin/shared";
import { LoginScreen } from "./src/screens/LoginScreen";
import { DevicesScreen } from "./src/screens/DevicesScreen";
import { RegisterDeviceScreen } from "./src/screens/RegisterDeviceScreen";
import { PassportScreen } from "./src/screens/PassportScreen";
import { ScannerScreen } from "./src/screens/ScannerScreen";
import { RepairsScreen } from "./src/screens/RepairsScreen";
import { ShopPortalScreen } from "./src/screens/ShopPortalScreen";

type Tab = "devices" | "register" | "passport" | "scanner" | "repairs" | "shop";

interface MobileSession {
  token: string;
  role: UserRole;
  baseUrl: string;
}

export default function App() {
  const [session, setSession] = React.useState<MobileSession | null>(null);
  const [tab, setTab] = React.useState<Tab>("devices");
  const [selectedFsid, setSelectedFsid] = React.useState<string | null>(null);
  const [prefill, setPrefill] = React.useState<{ identifier?: string; modelNumber?: string }>({});

  const isShopUser =
    session?.role === "technician" ||
    session?.role === "shop_admin" ||
    session?.role === "platform_admin";

  const navTabs: Array<{ key: Tab; label: string }> = isShopUser
    ? [
        { key: "devices", label: "Devices" },
        { key: "shop", label: "Shop Portal" },
        { key: "repairs", label: "Repairs" },
        { key: "scanner", label: "Scan QR" }
      ]
    : [
        { key: "devices", label: "My Devices" },
        { key: "scanner", label: "Scan QR" },
        { key: "repairs", label: "History" }
      ];

  return (
    <SafeAreaView style={styles.root}>
      {!session ? (
        <View style={styles.content}>
          <LoginScreen
            onSignedIn={(nextSession) => {
              setSession(nextSession);
              setTab(
                nextSession.role === "technician" || nextSession.role === "shop_admin"
                  ? "shop"
                  : "devices"
              );
            }}
          />
        </View>
      ) : (
        <>
          <View style={styles.nav}>
            {navTabs.map((item) => (
              <TouchableOpacity
                key={item.key}
                style={[styles.navItem, tab === item.key && styles.navActive]}
                onPress={() => setTab(item.key)}
              >
                <Text style={[styles.navText, tab === item.key && styles.navTextActive]}>
                  {item.label}
                </Text>
              </TouchableOpacity>
            ))}
            <TouchableOpacity
              style={styles.signOutBtn}
              onPress={() => {
                setSession(null);
                setSelectedFsid(null);
                setTab("devices");
              }}
            >
              <Text style={styles.signOutText}>Sign out</Text>
            </TouchableOpacity>
          </View>

          <View style={styles.content}>
            {tab === "devices" ? (
              <DevicesScreen
                accessToken={session.token}
                baseUrl={session.baseUrl}
                onSelectDevice={(fsid) => {
                  setSelectedFsid(fsid);
                  setTab("passport");
                }}
                onRegisterNew={() => setTab("register")}
                onScanQr={() => setTab("scanner")}
              />
            ) : tab === "shop" && isShopUser ? (
              <ShopPortalScreen
                accessToken={session.token}
                baseUrl={session.baseUrl}
                onOpenPassport={(fsid) => {
                  setSelectedFsid(fsid);
                  setTab("passport");
                }}
              />
            ) : tab === "register" ? (
              <RegisterDeviceScreen
                accessToken={session.token}
                baseUrl={session.baseUrl}
                {...(prefill.identifier !== undefined ? { prefillIdentifier: prefill.identifier } : {})}
                {...(prefill.modelNumber !== undefined ? { prefillModelNumber: prefill.modelNumber } : {})}
                onRegistered={(fsid) => {
                  setSelectedFsid(fsid);
                  setTab("passport");
                }}
              />
            ) : tab === "passport" && selectedFsid ? (
              <PassportScreen
                accessToken={session.token}
                baseUrl={session.baseUrl}
                fixspinId={selectedFsid}
              />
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
              <RepairsScreen
                accessToken={session.token}
                baseUrl={session.baseUrl}
                userRole={session.role}
                onRegisterNew={() => setTab("register")}
                onScanQr={() => setTab("scanner")}
              />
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
    alignItems: "center",
    borderBottomWidth: 1,
    borderColor: "#cbd5e1",
    backgroundColor: "#fff",
    padding: 8,
    gap: 6
  },
  navItem: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6 },
  navActive: { backgroundColor: "#0f766e" },
  navText: { fontSize: 12, fontWeight: "600", color: "#334155" },
  navTextActive: { color: "#fff" },
  signOutBtn: { marginLeft: "auto", paddingHorizontal: 8, paddingVertical: 6 },
  signOutText: { fontSize: 12, fontWeight: "600", color: "#b91c1c" },
  content: { flex: 1, padding: 16 }
});
