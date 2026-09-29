import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { readCustomerAuthSources } from "../test-support/customerAuthSource";

/*
 * Security seam for the v2 (Gojek-pattern) sign-in presentation.
 *
 * Sign-in logic stays in CustomerAuthScreen. v2 is presentation only: one
 * gated early return hands a typed view model of the screen's EXISTING state,
 * derived values and handlers to CustomerAuthV2View. These source scans keep
 * it that way:
 *   - exactly one gate, after every hook, so the rules of hooks hold and every
 *     effect (secure window, redirect resume, reCAPTCHA) runs for both views;
 *   - the gate adds no side effects: the only state setters it calls are the
 *     thin closures the legacy JSX already uses inline;
 *   - the routes choose the presentation from the shell variant;
 *   - nothing under src/screens/v2/auth reaches an auth provider, analytics,
 *     redirect validation, session storage, the router, or the logs, and none
 *     of it re-derives an enable rule.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(testDir, "../..");
const read = (relative: string) => fs.readFileSync(path.join(appRoot, relative), "utf8");

const screenSource = read("src/screens/CustomerAuthScreen.tsx");
const componentStart = screenSource.indexOf("export function CustomerAuthScreen(");
// The first module-level declaration after the component (its sections now
// live in src/screens/customerAuth/).
const componentEnd = screenSource.indexOf("\nfunction resolvePostLoginPath(");
const component = screenSource.slice(componentStart, componentEnd);

const GATE = 'if (presentation === "v2" && !isDesktopShell) {';
const GATE_RETURN = "return <CustomerAuthV2View vm={vm} />;";
const LEGACY_RETURN =
  /return \(\s*<View style=\{styles\.viewport\} testID=\{mode === "login" \? "login-screen" : "register-screen"\}>/;

const v2AuthDir = path.join(appRoot, "src/screens/v2/auth");
const v2AuthFiles = fs
  .readdirSync(v2AuthDir)
  .filter((name) => /\.(ts|tsx)$/.test(name))
  .map((name) => ({ name, source: fs.readFileSync(path.join(v2AuthDir, name), "utf8") }));

const FORBIDDEN_IMPORT =
  /firebase|lineLogin|nativeAppleAuth|nativeLineAuth|nativeFacebookAuth|@mobile\/analytics|routeGuard|sanitizeCallbackPath|mobileSession|authSession/;

/** Every `setX(...)` call in `source`, with its balanced argument list. */
function setterCalls(source: string): string[] {
  const calls: string[] = [];
  for (const match of source.matchAll(/\bset[A-Z]\w*\(/g)) {
    const start = match.index ?? 0;
    let depth = 0;
    for (let i = start + match[0].length - 1; i < source.length; i += 1) {
      if (source[i] === "(") depth += 1;
      if (source[i] === ")") depth -= 1;
      if (depth === 0) {
        calls.push(source.slice(start, i + 1));
        break;
      }
    }
  }
  return calls;
}

function importSpecifiers(source: string): string[] {
  const specifiers: string[] = [];
  const patterns = [
    /\bfrom\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\bimport\s+["']([^"']+)["']/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ];
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) specifiers.push(match[1]);
  }
  return specifiers;
}

describe("auth v2 seam (presentation only)", () => {
  it("CustomerAuthScreen > takes an optional presentation prop that defaults to legacy", () => {
    expect(component.length).toBeGreaterThan(0);
    // Welcome & Get started adds `welcomeV2`, off unless the route turns it on
    // (the market's feature.welcome_v2 on the v2 shell).
    expect(screenSource).toContain(
      'export function CustomerAuthScreen({ mode, presentation = "legacy", welcomeV2 = false }: { mode: "login" | "register"; presentation?: "legacy" | "v2"; welcomeV2?: boolean })',
    );
  });

  it("CustomerAuthScreen > has exactly one v2 gate, after the last hook and before the legacy return", () => {
    // Counted across the screen and every module split out of it: a second
    // gate in an extracted section is still a second gate.
    expect(readCustomerAuthSources(appRoot).split('presentation === "v2"').length - 1).toBe(1);
    const gateAt = component.indexOf(GATE);
    const lastEffectAt = component.lastIndexOf("useEffect(");
    const legacyReturnAt = component.search(LEGACY_RETURN);

    expect(gateAt).toBeGreaterThan(-1);
    expect(legacyReturnAt).toBeGreaterThan(-1);
    expect(gateAt).toBeGreaterThan(lastEffectAt);
    expect(gateAt).toBeLessThan(legacyReturnAt);
    // Rules of hooks: nothing from the gate to the end of the component may
    // call a hook, or the two presentations would run different hook lists.
    expect(component.slice(gateAt).match(/\buse[A-Z]\w*\(/g)).toBeNull();
  });

  it("CustomerAuthScreen > the gate only builds the view model and returns the v2 view", () => {
    const gateAt = component.indexOf(GATE);
    const gateReturnAt = component.indexOf(GATE_RETURN, gateAt);
    expect(gateReturnAt).toBeGreaterThan(gateAt);
    const block = component.slice(gateAt, gateReturnAt + GATE_RETURN.length);

    expect(block).toContain("const vm: CustomerAuthV2ViewModel = {");
    expect(block).not.toMatch(/\bawait\b|console\.|router\.|\btrack[A-Z]|emit[A-Z]\w*\(|haptics\.|toastCtx/);
    // No new side effects: the only setters are the legacy inline closures.
    const setters = [...new Set(setterCalls(block))].sort();
    expect(setters).toEqual(
      [
        "setAgeAttested((attested) => !attested)",
        "setCountryMenuOpen(false)",
        "setLegalConsentFocused(false)",
        "setLegalConsentFocused(true)",
        "setPhoneFocused(false)",
        "setPhoneFocused(true)",
        "setProviderError(null)",
      ].sort(),
    );
    // The reCAPTCHA host and the legacy bottom-nav rule travel unchanged.
    expect(block).toContain("recaptchaModal: liveAuth ? recaptchaModal : null,");
    expect(block).toContain("showLegacyBottomNav: isMobileShell && !bottomNavHosted,");
    // Welcome v2 is a view-model branch like the rest: null unless the route
    // turned it on, and its handlers are the screen's own (Close and "Try
    // another method" navigate in the screen, never in the view).
    expect(block).toContain("welcome: welcomeV2");
    expect(block).toContain("onClose: handleCloseAuth,");
    expect(block).toContain("onTryAnotherMethod: handleChangePhone,");
  });

  it("routes > choose the presentation from the customer shell variant", () => {
    for (const [route, mode] of [
      ["app/login.tsx", "login"],
      ["app/register.tsx", "register"],
    ] as const) {
      const source = read(route);
      expect(source).toContain(
        'import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";',
      );
      expect(source).toContain("useCustomerShellVariant()");
      expect(source).toContain("presentation={variant}");
      expect(source).toContain(`mode="${mode}"`);
      expect(source).toContain("CustomerAuthScreen");
    }
  });

  it("v2 auth files > never import auth providers, analytics, redirect validation or sessions", () => {
    expect(v2AuthFiles.length).toBeGreaterThan(0);
    const offenders = v2AuthFiles.flatMap(({ name, source }) =>
      importSpecifiers(source)
        .filter((specifier) => FORBIDDEN_IMPORT.test(specifier))
        .map((specifier) => `${name}: ${specifier}`),
    );
    expect(offenders).toEqual([]);
  });

  it("v2 auth files > never import the screen back (no cycle, no second copy of its logic)", () => {
    const offenders = v2AuthFiles.flatMap(({ name, source }) =>
      importSpecifiers(source)
        .filter((specifier) =>
          /screens\/CustomerAuthScreen|^@mobile\/auth\/(?!consentFocus$)/.test(specifier),
        )
        .map((specifier) => `${name}: ${specifier}`),
    );
    expect(offenders).toEqual([]);
  });

  it("v2 auth files > never navigate, log, or re-derive the phone and enable rules", () => {
    const offenders = v2AuthFiles.flatMap(({ name, source }) =>
      [
        "useRouter",
        "useNavigation",
        "router.",
        "console.",
        "toValidPhoneE164",
        "canAttemptPhoneOtpSend",
        // Security review 2026-09-27: no browser hand-off, storage or network.
        "Linking",
        "openURL",
        "expo-web-browser",
        "AsyncStorage",
        "secure-store",
        "localStorage",
        "fetch(",
      ]
        .filter((token) => source.includes(token))
        .map((token) => `${name}: ${token}`),
    );
    expect(offenders).toEqual([]);
  });

  it("v2 auth files > link only to fixed in-app pages, never to a built href", () => {
    const allowed = new Set(["/login", "/register", "/privacy-notice", "/terms-of-service"]);
    const offenders = v2AuthFiles.flatMap(({ name, source }) =>
      [...source.matchAll(/\bhref=(\{[^}]*\}|"[^"]*")/g)]
        .map((match) => match[1])
        .filter((value) => {
          const literal = /^\{?\s*"([^"]+)"\s*(as never)?\s*\}?$/.exec(value)?.[1];
          return !(literal && allowed.has(literal));
        })
        .map((value) => `${name}: href=${value}`),
    );
    expect(offenders).toEqual([]);
  });
});
