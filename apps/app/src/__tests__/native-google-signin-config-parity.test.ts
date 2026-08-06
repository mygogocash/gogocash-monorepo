import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { describe, expect, it } from "vitest";

describe("native Google Sign-In config > app.config.js + .env.example", () => {
  const appConfigSource = readFileSync(
    resolve(__dirname, "../../app.config.js"),
    "utf8",
  );
  const envExampleSource = readFileSync(
    resolve(__dirname, "../../.env.example"),
    "utf8",
  );
  const packageJson = JSON.parse(
    readFileSync(resolve(__dirname, "../../package.json"), "utf8"),
  ) as { dependencies?: Record<string, string> };

  it("depends on @react-native-google-signin/google-signin", () => {
    expect(
      packageJson.dependencies?.["@react-native-google-signin/google-signin"],
    ).toBeTruthy();
  });

  it("keeps native auth on a runtime at or above the callback-safe 0.3.2", () => {
    // Was pinned to the 0.3.2 literal. The requirement is that google-signin JS
    // never reaches a binary below the runtime that introduced it — a floor, not an
    // equality. 0.4.0 (expo-glass-effect) satisfies it.
    const version = /version: "([\d.]+)"/.exec(appConfigSource)?.[1] ?? "0.0.0";
    const [major, minor, patch] = version.split(".").map(Number);
    expect(major > 0 || minor > 3 || (minor === 3 && patch >= 2)).toBe(true);
  });

  it("always registers the Google Sign-In config plugin", () => {
    expect(appConfigSource).toContain(
      "@react-native-google-signin/google-signin",
    );
  });

  it("wires iosUrlScheme from the iOS client id when set", () => {
    expect(appConfigSource).toContain("iosUrlScheme");
    expect(appConfigSource).toContain("EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID");
  });

  it("exposes Google client ids on expo extra", () => {
    expect(appConfigSource).toContain("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID");
    expect(appConfigSource).toMatch(/googleWebClientId|GOOGLE_WEB_CLIENT_ID/);
  });

  it("documents empty Google client id env vars in .env.example", () => {
    expect(envExampleSource).toContain("EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID=");
    expect(envExampleSource).toContain("EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID=");
  });
});
