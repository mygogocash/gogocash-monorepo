import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * PH-4.2 static guardrail — UI-only feature flags (getUiFlag / PostHog SDK
 * flag surfaces) must never be importable or callable from money-path
 * modules. A flag may change copy or ordering; it must never change what a
 * customer is paid, charged, or owed. This test greps source, not types —
 * it fails loudly on any match rather than trying to be clever about intent.
 */

const APP_DIR = resolve(__dirname, "..", "..");
const REPO_ROOT = resolve(APP_DIR, "..", "..");
const API_SRC = resolve(REPO_ROOT, "apps", "api", "src");
const APP_SRC = resolve(REPO_ROOT, "apps", "app", "src");

const MONEY_PATH_API_DIRS = ["withdraw", "point", "involve", "involve-xtra"].map((dir) =>
  join(API_SRC, dir),
);

const MONEY_PATH_APP_SCREEN_FILES = [
  "screens/CustomerWalletScreen.tsx",
  "screens/CustomerMoneyActionScreen.tsx",
  "screens/CustomerWithdrawMethodScreen.tsx",
  "screens/CustomerMyCashbackSignInScreen.tsx",
  "screens/CustomerLinkCashbackScreen.tsx",
].map((relPath) => join(APP_SRC, relPath));

// screens/customerMoneyAction holds the sections split out of
// CustomerMoneyActionScreen (withdraw amount, totals, payout forms), so the
// ban covers them as well as the screen file.
const MONEY_PATH_APP_DIRS = ["withdraw", "screens/customerMoneyAction"].map((dir) =>
  join(APP_SRC, dir),
);

function listSourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "node_modules" || entry === "dist") continue;
      out.push(...listSourceFiles(full));
      continue;
    }
    if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith(".d.ts")) {
      out.push(full);
    }
  }
  return out;
}

/** Import specifiers pulling in a PostHog SDK or the UI-flags wrapper. */
const FLAG_IMPORT_RE = /from\s*['"][^'"]*(posthog|uiFlags)[^'"]*['"]/i;
/** Direct calls into a feature-flag getter, however it was obtained. */
const FLAG_CALL_RE = /\b(getUiFlag|getFeatureFlag|getFeatureFlagPayload|isFeatureEnabled)\s*\(/;

function assertFileHasNoFlagUsage(file: string, root: string, violations: string[]): void {
  const source = readFileSync(file, "utf8");
  const rel = relative(root, file).replace(/\\/g, "/");
  if (FLAG_IMPORT_RE.test(source)) {
    violations.push(`${rel}: imports a PostHog/flag module (FLAG_IMPORT_RE)`);
  }
  if (FLAG_CALL_RE.test(source)) {
    violations.push(`${rel}: calls a feature-flag getter (FLAG_CALL_RE)`);
  }
}

describe("analytics-flag-money-path-ban (PH-4.2)", () => {
  it("apps/api money-path modules (withdraw/point/involve/involve-xtra) never import or call feature flags", () => {
    const violations: string[] = [];
    for (const dir of MONEY_PATH_API_DIRS) {
      for (const file of listSourceFiles(dir)) {
        assertFileHasNoFlagUsage(file, API_SRC, violations);
      }
    }
    expect(violations).toEqual([]);
  });

  it("apps/app money screens never import or call feature flags", () => {
    const violations: string[] = [];
    for (const file of MONEY_PATH_APP_SCREEN_FILES) {
      assertFileHasNoFlagUsage(file, APP_SRC, violations);
    }
    expect(violations).toEqual([]);
  });

  it("apps/app withdraw and money-action modules never import or call feature flags", () => {
    const violations: string[] = [];
    for (const dir of MONEY_PATH_APP_DIRS) {
      for (const file of listSourceFiles(dir)) {
        assertFileHasNoFlagUsage(file, APP_SRC, violations);
      }
    }
    expect(violations).toEqual([]);
  });

  it("sanity check — the scanner actually flags a synthetic violation (proves the regex is not vacuously true)", () => {
    const violations: string[] = [];
    const fakeFile = join(API_SRC, "withdraw", "__does_not_exist_probe.ts");
    // Directly exercise the matcher functions against synthetic source instead
    // of writing a temp file — proves FLAG_IMPORT_RE / FLAG_CALL_RE actually fire.
    const synthetic = `import { getUiFlag } from "@mobile/analytics/uiFlags";\nconst x = getFeatureFlag("foo");\n`;
    const rel = "withdraw/__does_not_exist_probe.ts";
    if (FLAG_IMPORT_RE.test(synthetic)) violations.push(`${rel}: import`);
    if (FLAG_CALL_RE.test(synthetic)) violations.push(`${rel}: call`);
    expect(violations.length).toBeGreaterThan(0);
    expect(fakeFile).toContain("__does_not_exist_probe.ts");
  });
});
