import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

describe("expo updates config > app.config.js", () => {
  const configSource = readFileSync(
    resolve(__dirname, "../../app.config.js"),
    "utf8",
  );

  it("defines runtimeVersion policy appVersion for OTA compatibility", () => {
    expect(configSource).toContain("runtimeVersion");
    expect(configSource).toContain("policy: \"appVersion\"");
  });

  it("defines EAS updates URL when project id is available", () => {
    expect(configSource).toContain("updates:");
    expect(configSource).toContain("https://u.expo.dev/");
    expect(configSource).toContain("EXPO_PUBLIC_EAS_PROJECT_ID");
    expect(configSource).toContain('checkAutomatically: "ON_LOAD"');
    expect(configSource).toContain("fallbackToCacheTimeout: 0");
  });

  it("lists expo-updates config plugin for native OTA manifest wiring", () => {
    expect(configSource).toContain('"expo-updates"');
  });
});

/**
 * The guard that was missing.
 *
 * runtimeVersion follows appVersion, so a native module added WITHOUT bumping
 * `version` gets OTA-published to binaries that do not contain it. That is not
 * hypothetical: expo-glass-effect was added at 0.3.2 and the bottom nav calls
 * isLiquidGlassAvailable() at module scope on every screen, so an update would have
 * faulted app-wide. The existing tests pinned the runtimeVersion POLICY but nothing
 * tied the version to the native surface, which is how it slipped through.
 *
 * Adding a native module now means adding a row here and bumping `version`.
 */
describe("native runtime roster", () => {
  const configSource = readFileSync(resolve(__dirname, "../../app.config.js"), "utf8");
  const pkg = JSON.parse(
    readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
  ) as { dependencies: Record<string, string> };

  /** native module -> the app version whose binaries first contain it */
  const NATIVE_RUNTIME = [
    { introducedIn: "0.2.0", pkg: "@react-native-firebase/app" },
    { introducedIn: "0.3.0", pkg: "@react-native-google-signin/google-signin" },
    { introducedIn: "0.4.0", pkg: "expo-glass-effect" },
  ] as const;

  const parse = (v: string) => v.split(".").map(Number);
  const gte = (a: string, b: string) => {
    const [x, y, z] = parse(a);
    const [p, q, r] = parse(b);
    return x !== p ? x > p : y !== q ? y > q : z >= r;
  };

  const configVersion =
    /version: "([\d.]+)"/.exec(configSource)?.[1] ?? "0.0.0";

  it("version > given every native module in the roster > then it is high enough for all of them", () => {
    for (const entry of NATIVE_RUNTIME) {
      if (!pkg.dependencies[entry.pkg]) {
        continue;
      }
      expect(
        gte(configVersion, entry.introducedIn),
        `${entry.pkg} needs version >= ${entry.introducedIn}, config says ${configVersion}`,
      ).toBe(true);
    }
  });

  it("roster > given a native dependency > then it is accounted for", () => {
    // Not exhaustive detection — a roster. Its job is to make the NEXT person
    // adding a native module think about the runtime instead of shipping an OTA
    // that faults on older binaries.
    expect(pkg.dependencies["expo-glass-effect"]).toBeDefined();
    expect(NATIVE_RUNTIME.some((e) => e.pkg === "expo-glass-effect")).toBe(true);
  });

  it("version > given the glass module is present > then this is 0.4.0 or later", () => {
    expect(gte(configVersion, "0.4.0")).toBe(true);
  });
});
