import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const appRoot = resolve(__dirname, "../..");
const read = (rel: string) => readFileSync(resolve(appRoot, rel), "utf8");

/**
 * Cross-check: native login uses RNFB; logout must tear down the same stack
 * (and must not initialize JS Firebase solely for logout on native).
 */
describe("auth login/logout system cross-check", () => {
  it("native Google login > exchanges via RNFB, not Firebase JS SDK", () => {
    const source = read("src/auth/nativeGoogleAuth.ts");
    expect(source).toContain("@react-native-firebase/auth");
    expect(source).toContain("GoogleAuthProvider.credential");
    expect(source).toContain("signInWithCredential");
    expect(source).not.toMatch(/from ["']firebase\/auth["']/);
  });

  it("native phone confirm > uses RNFB credential path on iOS (no confirmation.confirm)", () => {
    const source = read("src/auth/nativePhoneAuth.ts");
    expect(source).toContain("@react-native-firebase/auth");
    expect(source).toMatch(/PhoneAuthProvider\.credential/);
    expect(source).toContain("signInWithCredential");
    // Must not call confirmation.confirm() on iOS — that path hard-crashes.
    expect(source).not.toMatch(/await\s+confirmation\.confirm\s*\(/);
  });

  it("logout > signs out RNFB + Google Sign-In on native and skips unused JS SDK init", () => {
    const source = read("src/auth/firebaseClient.ts");
    expect(source).toContain("signOutNativeFirebaseClients");
    expect(source).toContain("@react-native-firebase/auth");
    expect(source).toContain("GoogleSignin.signOut");
    // Restore process-local SDK configuration defensively after an OTA reload;
    // native crash attribution still requires a physical-device stack trace.
    expect(source).toContain("GoogleSignin.configure");
    expect(source).toContain("hasPreviousSignIn");
    expect(source).toContain('Platform.OS === "web" || cachedAuth !== null');
  });

  it("profile menu logout > uses useMobileLogout (not fire-and-forget clearMobileAppSession)", () => {
    const menu = read("src/components/CustomerProfileMenu.tsx");
    expect(menu).toContain("useMobileLogout");
    expect(menu).not.toMatch(
      /onPress=\{\(\) => \{\s*void clearMobileAppSession\(\)/,
    );
  });

  it("logout chokepoint > clearMobileAppSession still calls signOutFirebaseClient", () => {
    const source = read("src/auth/session.ts");
    expect(source).toContain("signOutFirebaseClient");
    expect(source).toContain("syncBackgroundPromptMonitorConfig");
    expect(source).toContain("clearLineAuthState");
    // Store deletion failures must not skip the remaining credential cleanup;
    // the caller receives a structured failure after every attempt finishes.
    expect(source).toMatch(
      /stores\.map\(async \(store\) => \{[\s\S]*clearSession/,
    );
  });

  it("GoGoTrack bridge > does not re-enable monitor when JWT is null after logout", () => {
    const source = read("src/gototrack/GoGoTrackBackgroundPromptBridge.tsx");
    expect(source).toContain("if (!requestIdentity || !accountScope) return");
  });

  it("profile logout > uses shared useMobileLogout (full teardown + /login)", () => {
    const profile = read("src/screens/CustomerProfileScreen.tsx");
    const hook = read("src/auth/useMobileLogout.ts");
    expect(profile).toContain("useMobileLogout");
    expect(hook).toContain("clearMobileAppSession");
    expect(hook).toContain('router.replace("/login"');
    expect(hook).toContain("queryClient.clear()");
  });

  it("automatic invalidation > authenticated 401s and stale guards use the full teardown", () => {
    const sharedClient = read("src/api/sharedClient.ts");
    const authGuard = read("src/auth/useAuthGuardSession.ts");

    expect(sharedClient).toContain(
      "invalidateSession: invalidateSharedMobileSession",
    );
    expect(sharedClient).toContain(
      "await clearMobileAppSession({ expectedAccessToken: failedToken })",
    );
    expect(authGuard).toContain("expectedAccessToken: session.access_token");
  });
});
