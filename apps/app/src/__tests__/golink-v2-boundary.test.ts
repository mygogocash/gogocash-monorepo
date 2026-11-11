import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { webGoLinkFeature } from "@mobile/design/webDesignParity";
import { EN_VALUE_TO_KEY, MESSAGES } from "@mobile/i18n/messages";

/*
 * Boundary for the v2 (Gojek-pattern) GoGoLink sheets in src/screens/v2/golink.
 *
 * GoGoLink is a money path: the clipboard read, validation, resolve, mint,
 * consent wall, auth redirect and analytics all stay in CustomerGoLinkScreen.
 * The v2 files only present what the screen hands them. These source scans
 * keep it that way, and hold the files to the app-wide style rules:
 *   - imports come only from an allowlist of theme, v2 primitives, copy and
 *     pure display helpers; resolution modules may be imported for TYPES only;
 *   - no money-path, legal, auth, router, analytics or clipboard name appears,
 *     even in a comment (several whole-app scans key off those names);
 *   - no side effects: no logging and no timers;
 *   - colours come from tokens (no hex, no rgb literals), font sizes sit on
 *     the working scale, and the banned style forms never appear;
 *   - every string goes through tc() with a literal, a webGoLinkFeature key or
 *     the screen's error key, and every one resolves in Thai AND Vietnamese.
 */

const testDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(testDir, "../..");
const golinkDir = path.join(appRoot, "src/screens/v2/golink");

function listSourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return listSourceFiles(full);
    return /\.(ts|tsx)$/.test(entry.name) ? [full] : [];
  });
}

/** Drops block and line comments so code-level rules ignore prose (e.g. "#1873"). */
function stripComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

type SourceFile = {
  readonly name: string;
  /** Raw text, comments included. */
  readonly source: string;
  /** Comments removed. */
  readonly code: string;
};

const files: readonly SourceFile[] = listSourceFiles(golinkDir).map((full) => {
  const source = fs.readFileSync(full, "utf8");
  return { name: path.relative(golinkDir, full), source, code: stripComments(source) };
});

type ImportRef = { readonly specifier: string; readonly typeOnly: boolean };

/** Every module a file pulls in: static, side-effect, re-export, dynamic and require. */
function importRefs(code: string): ImportRef[] {
  const refs: ImportRef[] = [];
  for (const match of code.matchAll(/\bimport\s+(type\s+)?[^;"']*?\bfrom\s+["']([^"']+)["']/g)) {
    refs.push({ specifier: match[2], typeOnly: Boolean(match[1]) });
  }
  for (const match of code.matchAll(/\bexport\s+(type\s+)?[^;"']*?\bfrom\s+["']([^"']+)["']/g)) {
    refs.push({ specifier: match[2], typeOnly: Boolean(match[1]) });
  }
  for (const pattern of [
    /\bimport\s+["']([^"']+)["']/g,
    /\bimport\s*\(\s*["']([^"']+)["']\s*\)/g,
    /\brequire\s*\(\s*["']([^"']+)["']\s*\)/g,
  ]) {
    for (const match of code.matchAll(pattern)) {
      refs.push({ specifier: match[1], typeOnly: false });
    }
  }
  return refs;
}

const ALLOWED_IMPORTS: readonly RegExp[] = [
  /^react$/,
  /^react-native$/,
  /^react-native-reanimated$/,
  /^react-native-safe-area-context$/,
  /^@mobile\/theme\/[\w/]+$/,
  /^@mobile\/components\/v2\/[\w/]+$/,
  /^@mobile\/components\/SpringPressable$/,
  // Reads a button's `haptic` prop and names a moment. SpringPressable plays it; nothing here does.
  /^@mobile\/lib\/buttonHaptic$/,
  /^@mobile\/components\/GradientFill$/,
  /^@mobile\/design\/webDesignParity$/,
  /^@mobile\/i18n\/useCopy$/,
  /^@mobile\/hooks\/useReducedMotion$/,
  // Pure display helpers the result sheet mirrors from the legacy dialog.
  /^@mobile\/features\/golink$/,
  /^@mobile\/api\/golinkPreview$/,
  /^@mobile\/api\/mediaUrl$/,
  /^@mobile\/api\/offerLogo$/,
  /^@mobile\/api\/optimizedImageUrl$/,
  // Siblings in this folder.
  /^\.\/[\w.-]+$/,
  // The two fixtures-mode demo images, nothing else from assets.
  /^(\.\.\/)+assets\/golink-result-(product-demo|shop-badge)\.png$/,
];

/** Resolution state shapes: `import type` only, never a value (no resolve/mint). */
const TYPE_ONLY_IMPORTS: readonly RegExp[] = [
  /^@mobile\/features\/useGoLinkResolution$/,
  /^@mobile\/features\/golinkResolve$/,
];

/** Names that must not appear anywhere in these files, comments included. */
const BANNED_ANYWHERE: ReadonlyArray<readonly [RegExp, string]> = [
  [/@mobile\/lib\/clipboard/, "the clipboard module"],
  [/expo-clipboard/, "expo-clipboard"],
  [/readClipboard/, "a clipboard read"],
  [/goLinkFailureRemedy/, "the failure-remedy mapper"],
  [/@mobile\/legal\//, "a legal module"],
  [/@mobile\/auth\//, "an auth module"],
  [/requestLegalAcceptancePrompt/, "the legal prompt channel"],
  [/subscribeLegalAcceptancePrompt/, "the legal prompt channel"],
  [/openGoLinkTracked/, "the tracked click-out"],
  [/fetchGoLinkPreview/, "the preview fetch"],
  [/buildLoginRedirectWithCallback/, "the auth redirect"],
  [/ShopRedirectOverlay/, "the consent wall"],
  [/TextInput/, "a text box (the field is a button by design, #1413)"],
  [/posthog/i, "PostHog"],
  [/@mobile\/analytics/, "analytics"],
  [/expo-router|expo-web-browser|expo-linking/, "navigation"],
  [/\buseRouter\b/, "the router"],
  [/\bLinking\b/, "Linking"],
];

/** Code-level rules (comments stripped). */
const BANNED_IN_CODE: ReadonlyArray<readonly [RegExp, string]> = [
  [/#[0-9A-Fa-f]{3,8}\b/, "a hex colour literal (use tokens)"],
  [/\brgba?\s*\(/, "an rgb() colour literal (use tokens)"],
  [/absoluteFillObject/, "StyleSheet.absoluteFillObject (absent in RN 0.88)"],
  [/letterSpacing:\s*-/, "negative letterSpacing"],
  [/["']900["']/, 'fontWeight "900"'],
  [/\bbouncy\b/, "spring.bouncy"],
  [/\bpointerEvents=/, "the pointerEvents prop (put it in style)"],
  [/\bconsole\./, "logging"],
  [/\bset(?:Timeout|Interval)\s*\(/, "a timer"],
];

const ALLOWED_FONT_SIZES = new Set([13, 15, 17, 20, 22, 28]);

/**
 * Text styles that set a size, and the literal sizes off the v2 scale. A read
 * of `v2Type` (`...v2Type.title`, `fontSize: v2Type.body.fontSize`) sets a size
 * from the scale by construction, so it counts as sized and is never off it.
 */
function textSizes(code: string): { sized: number; offScale: number[] } {
  const offScale: number[] = [];
  let sized = 0;
  for (const match of code.matchAll(/fontSize:\s*([\d.]+)/g)) {
    sized += 1;
    const size = Number(match[1]);
    if (!ALLOWED_FONT_SIZES.has(size)) offScale.push(size);
  }
  sized += [...code.matchAll(/\bv2Type\.\w+/g)].length;
  return { sized, offScale };
}

/** The keys the screen may hand the sheet as `vm.errorKey`. */
const ERROR_KEYS = ["emptyError", "clipboardBlockedError", "brandNameError", "invalidUrlError"] as const;

type TcCall =
  | { readonly kind: "literal"; readonly english: string }
  | { readonly kind: "feature"; readonly key: string }
  | { readonly kind: "errorKey" }
  | { readonly kind: "other"; readonly snippet: string };

function tcCalls(code: string): TcCall[] {
  const calls: TcCall[] = [];
  for (const match of code.matchAll(/\btc\(/g)) {
    const rest = code.slice((match.index ?? 0) + match[0].length);
    const literal = /^\s*"((?:[^"\\\n]|\\.)*)"\s*[,)]/.exec(rest);
    const feature = /^\s*webGoLinkFeature\.(\w+)\s*[,)]/.exec(rest);
    if (literal) {
      calls.push({ kind: "literal", english: JSON.parse(`"${literal[1]}"`) as string });
    } else if (feature) {
      calls.push({ kind: "feature", key: feature[1] });
    } else if (/^\s*vm\.errorKey\s*[,)]/.test(rest)) {
      calls.push({ kind: "errorKey" });
    } else {
      calls.push({ kind: "other", snippet: `tc(${rest.slice(0, 40)}` });
    }
  }
  return calls;
}

function expectResolvesInThaiAndVietnamese(english: string, where: string) {
  const key = EN_VALUE_TO_KEY.get(english);
  expect(key, `${where}: "${english}" has no catalog key`).toBeDefined();
  if (!key) return;
  expect(MESSAGES.th[key], `${where}: "${english}" (${key}) has no Thai`).toBeTruthy();
  expect(MESSAGES.vi[key], `${where}: "${english}" (${key}) has no Vietnamese`).toBeTruthy();
}

describe("v2 GoGoLink presentation boundary", () => {
  it("scans the folder it guards", () => {
    // Guards the guard: a wrong root would make every rule below pass vacuously.
    const names = files.map((file) => file.name);
    expect(names).toEqual(
      expect.arrayContaining([
        "goLinkSheetV2ViewModel.ts",
        "goLinkV2Parts.tsx",
        "GoLinkHeroPlateV2.tsx",
        "GoLinkPasteFieldV2.tsx",
        "GoLinkSheetV2.tsx",
      ]),
    );
    expect(files.flatMap((file) => tcCalls(file.code)).length).toBeGreaterThan(10);
  });

  it("imports only theme, v2 primitives, copy and pure display helpers", () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const ref of importRefs(file.code)) {
        if (TYPE_ONLY_IMPORTS.some((pattern) => pattern.test(ref.specifier))) {
          if (!ref.typeOnly) offenders.push(`${file.name}: value import from ${ref.specifier}`);
          continue;
        }
        if (!ALLOWED_IMPORTS.some((pattern) => pattern.test(ref.specifier))) {
          offenders.push(`${file.name}: ${ref.specifier}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  it("never names a money-path, legal, auth, router, analytics or clipboard module", () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const [pattern, what] of BANNED_ANYWHERE) {
        if (pattern.test(file.source)) offenders.push(`${file.name}: ${what}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("keeps colours on tokens, adds no side effects and avoids the banned style forms", () => {
    const offenders: string[] = [];
    for (const file of files) {
      for (const [pattern, what] of BANNED_IN_CODE) {
        if (pattern.test(file.code)) offenders.push(`${file.name}: ${what}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("uses font sizes from the v2 scale only", () => {
    const offenders: string[] = [];
    let sized = 0;
    for (const file of files) {
      const found = textSizes(file.code);
      sized += found.sized;
      for (const size of found.offScale) offenders.push(`${file.name}: fontSize ${size}`);
    }
    expect(sized).toBeGreaterThan(0);
    expect(offenders).toEqual([]);
  });

  it("counts a v2Type read as a sized text style, so moving the sizes to tokens keeps this scan alive", () => {
    // The design-token ratchet (#3357) fails a new literal font size, on the
    // scale or not, so new and migrated files read v2Type instead (#5662 L5).
    expect(
      textSizes("const s = { a: { ...v2Type.title }, b: { fontSize: v2Type.body.fontSize } };"),
    ).toEqual({ sized: 2, offScale: [] });
    expect(textSizes("const s = { a: { fontSize: 15 }, b: { fontSize: 14 } };")).toEqual({
      sized: 2,
      offScale: [14],
    });
    // Only v2Type sets a size: another v2 token, or a name that ends in v2Type, does not.
    expect(
      textSizes("const s = { a: v2Colors.brand, b: v2Other.title, c: myv2Type.title, d: v2Types.title };"),
    ).toEqual({ sized: 0, offScale: [] });
  });

  it("names the copy hook tc, so the scan below sees every string", () => {
    for (const file of files) {
      for (const match of file.code.matchAll(/(\w+)\s*=\s*useCopy\(\)/g)) {
        expect(match[1], `${file.name} names useCopy() "${match[1]}"`).toBe("tc");
      }
    }
  });

  it("calls tc() only with a literal, a webGoLinkFeature key or the screen's error key", () => {
    const offenders = files.flatMap((file) =>
      tcCalls(file.code)
        .filter((call) => call.kind === "other")
        .map((call) => `${file.name}: ${call.kind === "other" ? call.snippet : ""}`),
    );
    expect(offenders).toEqual([]);
  });

  it("resolves every string it shows in Thai and Vietnamese", () => {
    let checked = 0;
    for (const file of files) {
      for (const call of tcCalls(file.code)) {
        if (call.kind === "literal") {
          expectResolvesInThaiAndVietnamese(call.english, file.name);
          checked += 1;
        } else if (call.kind === "feature") {
          const english = (webGoLinkFeature as Record<string, string>)[call.key];
          expect(english, `${file.name}: webGoLinkFeature.${call.key} does not exist`).toBeTypeOf(
            "string",
          );
          expectResolvesInThaiAndVietnamese(english, `${file.name} (webGoLinkFeature.${call.key})`);
          checked += 1;
        }
      }
    }
    // The error keys arrive through vm.errorKey, so they are listed here.
    for (const key of ERROR_KEYS) {
      expectResolvesInThaiAndVietnamese(webGoLinkFeature[key], `vm.errorKey (${key})`);
    }
    expect(checked).toBeGreaterThan(10);
  });

  it("pins the #1873 per-visit note's Vietnamese, which names GoGoCash", () => {
    const english =
      "This link tracks cashback for this visit only. Start from GoGoCash again every time you shop.";
    expect(files.some((file) => file.source.includes(english))).toBe(true);
    const key = EN_VALUE_TO_KEY.get(english);
    expect(key).toBe("mobileW2_301");
    expect(MESSAGES.vi[key ?? ""]).toContain("GoGoCash");
    expect(MESSAGES.vi[key ?? ""]).not.toBe(english);
  });
});
