import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";

import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string) {
  return fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

function normalizeSource(source: string) {
  return source.replace(/\s+/g, " ");
}

function collectProductionSources(dir: string): string[] {
  const files: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "__tests__" || entry.name === "test-support") {
        continue;
      }
      files.push(...collectProductionSources(fullPath));
      continue;
    }
    if (entry.isFile() && (entry.name.endsWith(".tsx") || entry.name.endsWith(".ts"))) {
      files.push(fullPath);
    }
  }
  return files;
}

const productionFiles = collectProductionSources(path.join(mobileRoot, "src"));

function relative(file: string) {
  return path.relative(mobileRoot, file);
}

/**
 * Token / ladder modules may *define* native shadow* objects. Applying those
 * objects to a View on web logs the RN-web deprecation. Production UI must
 * use `boxShadow` instead.
 */
const SHADOW_TOKEN_FILES = new Set([
  "src/theme/tokens.ts",
  "src/theme/elevation.ts",
]);

// react-native-web (0.21) deprecates the per-prop shadow* / textShadow* style props
// in favor of the CSS `boxShadow` / `textShadow` shorthands, and logs a console warning
// for each deprecated prop it processes. RN core (native) still uses the per-prop form,
// so the cross-platform pattern is:
//   - shadow*    -> use the boxShadow token string (works on web AND native in RN 0.85)
//   - textShadow* -> Platform.select: web shorthand string, native keeps textShadow*
// These guards keep the Expo-web console free of those deprecation warnings.
describe("react-native-web style deprecation warnings stay fixed", () => {
  it("Toast > given the toast surface > then it uses the boxShadow token, not a spread of the deprecated shadow* object", () => {
    const toast = readMobileFile("src/components/Toast.tsx");
    expect(toast).toContain("boxShadow: shadows.cardCss");
    // Spreading the native shadow* object (`...shadows.card`) re-introduces the
    // "shadow* style props are deprecated" warning on react-native-web.
    expect(toast).not.toContain("...shadows.card");
    expect(toast).not.toContain("...shadows.bottomNav");
  });

  it("production UI > given customer sources > then no file spreads native shadow tokens into styles", () => {
    const offenders: string[] = [];
    for (const file of productionFiles) {
      const source = fs.readFileSync(file, "utf8");
      if (source.includes("...shadows.card") || source.includes("...shadows.bottomNav")) {
        offenders.push(relative(file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("production UI > given customer sources > then View styles do not apply per-prop shadow* (web deprecation)", () => {
    const offenders: string[] = [];
    for (const file of productionFiles) {
      const rel = relative(file);
      if (SHADOW_TOKEN_FILES.has(rel)) continue;
      const source = fs.readFileSync(file, "utf8");
      if (
        /\bshadowOffset\s*:/.test(source) ||
        /\bshadowOpacity\s*:/.test(source) ||
        /\bshadowRadius\s*:/.test(source)
      ) {
        offenders.push(rel);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("non-interactive overlays > given customer UI sources > then pointerEvents lives in style, not the deprecated prop", () => {
    // react-native-web 0.21 deprecates `pointerEvents` as a PROP (logs "props.pointerEvents
    // is deprecated. Use style.pointerEvents"). RN 0.85 supports `style.pointerEvents` on web
    // AND native, so the cross-platform fix moves it into the style object.
    const offenders: string[] = [];
    for (const file of productionFiles) {
      const source = fs.readFileSync(file, "utf8");
      if (/pointerEvents=/.test(source)) {
        offenders.push(relative(file));
      }
    }
    expect(offenders).toEqual([]);

    // #1868 made the toast pill tap-to-dismiss, so its OVERLAY moved from
    // "none" to "box-none": touches pass through the band to the app, and only
    // the pill (a direct child) is interactive. "none" would make the pill
    // untappable again; a missing entry would let the overlay swallow every
    // touch across its band. Both regressions matter, hence the exact value.
    const toast = readMobileFile("src/components/Toast.tsx");
    expect(
      toast,
      "src/components/Toast.tsx overlay must stay box-none in style: pass-through band, interactive pill"
    ).toContain('pointerEvents: "box-none"');

    const privacyGuard = readMobileFile("src/security/PrivacyScreenGuard.tsx");
    expect(
      privacyGuard,
      "src/security/PrivacyScreenGuard.tsx must keep the non-interactive intent in style"
    ).toContain('pointerEvents: "none"');
  });

  it("profile popover hero name > given the user name shadow > then textShadow is branched per platform (web shorthand, native textShadow*)", () => {
    const menu = readMobileFile("src/components/CustomerProfileMenu.tsx");
    const normalized = normalizeSource(menu);
    // Web receives the CSS `textShadow` shorthand (warning-free on react-native-web).
    expect(normalized).toContain(
      'web: { textShadow: "2px 2px 4px rgba(0, 0, 0, 0.3)" }'
    );
    // The deprecated per-prop form must live inside Platform.select's native branch
    // (so it is never emitted on web), not applied unconditionally.
    expect(normalized).toContain("Platform.select");
    expect(normalized).toContain("textShadowColor:");
  });

  it("production UI > given textShadow* > then web always gets the CSS shorthand, never the per-prop form alone", () => {
    const offenders: string[] = [];
    for (const file of productionFiles) {
      const source = fs.readFileSync(file, "utf8");
      if (!/textShadow(Color|Offset|Radius)\s*:/.test(source)) {
        continue;
      }
      const normalized = normalizeSource(source);
      if (!normalized.includes("Platform.select") || !/web:\s*\{\s*textShadow:/.test(normalized)) {
        offenders.push(relative(file));
      }
    }
    expect(offenders).toEqual([]);
  });
});
