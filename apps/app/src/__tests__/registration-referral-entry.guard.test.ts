import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

/**
 * #2249 — client half of the derived referral-forwarding guard.
 *
 * Presence assertions are not enough:
 * - the pending referral must be read BEFORE the provider round-trip
 *   (web LINE login navigates the document away)
 * - consumption must be gated on `is_new_user`
 * - a provider that finishes in a different document must re-read storage
 *   on the way back
 *
 * The create-account HTTP paths are the closed list. Any new file that posts
 * to one of them is discovered; a hand-written file list would miss it.
 */

const APP_SRC = join(__dirname, "..");
const AUTH_DIR = join(APP_SRC, "auth");
const SCREENS_DIR = join(APP_SRC, "screens");

const CREATE_ACCOUNT_PATHS = [
  "/auth/register",
  "/auth/line-login",
  "/auth/log-in/telegram",
  "/auth/log-in/telegram-miniapp",
  "/auth/minipay-siwe",
] as const;

const DIFFERENT_DOCUMENT_RETURN_FILES = [
  "screens/CustomerLineAuthCallbackScreen.tsx",
] as const;

function listTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      if (entry === "node_modules" || entry === "__tests__") continue;
      out.push(...listTsFiles(full));
      continue;
    }
    if (
      (entry.endsWith(".ts") || entry.endsWith(".tsx")) &&
      !entry.endsWith(".d.ts") &&
      !entry.endsWith(".test.ts") &&
      !entry.endsWith(".test.tsx")
    ) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (match) =>
    match.replace(/[^\n]/g, " "),
  );
}

function postsToCreateAccount(source: string): string[] {
  const hits = CREATE_ACCOUNT_PATHS.filter((path) => source.includes(path));
  // Firebase builds `/auth/register` from an intent variable, so the literal
  // path never appears. Count it when the register endpoint is clearly selected.
  if (
    !hits.includes("/auth/register") &&
    source.includes("/auth/${endpoint}") &&
    source.includes('"register"')
  ) {
    hits.push("/auth/register");
  }
  return hits;
}

function hasReferralBody(source: string): boolean {
  return /referral_id/.test(source) && /referralId/.test(source);
}

function extractBalancedObject(source: string, openBrace: number): string {
  if (source[openBrace] !== "{") {
    throw new Error(`expected '{' at ${openBrace}`);
  }
  let depth = 0;
  let quote: '"' | "'" | "`" | null = null;
  let escape = false;
  for (let i = openBrace; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (escape) {
        escape = false;
        continue;
      }
      if (ch === "\\") {
        escape = true;
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(openBrace, i + 1);
    }
  }
  throw new Error(`unbalanced object starting at ${openBrace}`);
}

function extractCallObjects(source: string, callee: string): string[] {
  const objects: string[] = [];
  const needle = `${callee}(`;
  let from = 0;
  while (from < source.length) {
    const start = source.indexOf(needle, from);
    if (start < 0) break;
    from = start + needle.length;
    const before = source.slice(Math.max(0, start - 48), start);
    if (/\bfunction\s+$/.test(before)) continue;
    const openParen = start + needle.length - 1;
    const openBrace = source.indexOf("{", openParen);
    const closeParen = source.indexOf(")", openParen);
    if (openBrace < 0 || (closeParen >= 0 && closeParen < openBrace)) {
      continue;
    }
    const between = source.slice(openParen + 1, openBrace).trim();
    if (between !== "") continue;
    objects.push(extractBalancedObject(source, openBrace));
  }
  return objects;
}

function objectForwardsReferral(objectLiteral: string): boolean {
  return /\breferralId\b/.test(objectLiteral);
}

const CREATE_ACCOUNT_EXCHANGES = [
  "exchangeLineAuth",
  "exchangeTelegramAuth",
  "exchangeTelegramMiniAppAuth",
  "exchangeFirebaseIdToken",
  "signInWithMiniPaySiwe",
] as const;

describe("client create-account referral forwarding (#2249)", () => {
  const authFiles = listTsFiles(AUTH_DIR).map((file) => ({
    rel: relative(APP_SRC, file).replace(/\\/g, "/"),
    source: stripComments(readFileSync(file, "utf8")),
  }));
  const screenFiles = listTsFiles(SCREENS_DIR).map((file) => ({
    rel: relative(APP_SRC, file).replace(/\\/g, "/"),
    source: stripComments(readFileSync(file, "utf8")),
  }));
  const allFiles = [...authFiles, ...screenFiles];

  const exchangeFiles = authFiles.filter(
    (file) => postsToCreateAccount(file.source).length > 0,
  );

  it("discovers at least one client module per live create-account route", () => {
    expect(exchangeFiles.length).toBeGreaterThan(0);
    const covered = new Set(
      exchangeFiles.flatMap((file) => postsToCreateAccount(file.source)),
    );
    for (const path of CREATE_ACCOUNT_PATHS) {
      expect(covered.has(path), path).toBe(true);
    }
  });

  it("every create-account exchange accepts a referralId and puts it on referral_id", () => {
    const missing = exchangeFiles
      .filter((file) => !hasReferralBody(file.source))
      .map((file) => file.rel);
    expect(missing).toEqual([]);
  });

  it("every create-account exchange call site forwards referralId", () => {
    const missing: string[] = [];
    for (const file of allFiles) {
      for (const callee of CREATE_ACCOUNT_EXCHANGES) {
        for (const objectLiteral of extractCallObjects(file.source, callee)) {
          if (!objectForwardsReferral(objectLiteral)) {
            missing.push(`${file.rel}:${callee}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("consumption is gated on is_new_user so a returning member does not burn the invite", () => {
    const ungated: string[] = [];
    for (const file of allFiles) {
      if (file.rel === "auth/pendingReferral.ts") continue;
      let from = 0;
      while (from < file.source.length) {
        const index = file.source.indexOf("consumePendingReferralId(", from);
        if (index < 0) break;
        from = index + 1;
        const window = file.source.slice(Math.max(0, index - 400), index);
        if (!/is_new_user\s*===\s*true/.test(window)) {
          ungated.push(`${file.rel}@${index}`);
        }
      }
    }
    expect(ungated).toEqual([]);
  });

  it("document-leaving provider starts peek the pending referral first", () => {
    // The sign-in screen and every module split out of it, so a provider start
    // moved into an extracted section is still checked.
    const screens = allFiles.filter(
      (file) =>
        file.rel === "screens/CustomerAuthScreen.tsx" ||
        file.rel.startsWith("screens/customerAuth/"),
    );
    expect(screens.some((file) => file.rel === "screens/CustomerAuthScreen.tsx")).toBe(true);
    const missing: string[] = [];
    for (const screen of screens) {
      for (const callee of ["requestLineLogin", "requestTelegramLogin"] as const) {
        let from = 0;
        while (from < screen.source.length) {
          const index = screen.source.indexOf(`${callee}(`, from);
          if (index < 0) break;
          from = index + 1;
          const window = screen.source.slice(Math.max(0, index - 800), index);
          if (!/peekPendingReferralId/.test(window)) {
            missing.push(`${screen.rel}:${callee}`);
          }
        }
      }
    }
    expect(missing).toEqual([]);
  });

  it("providers that finish in a different document re-read the pending referral on the way back", () => {
    const missing: string[] = [];
    for (const rel of DIFFERENT_DOCUMENT_RETURN_FILES) {
      const file = allFiles.find((candidate) => candidate.rel === rel);
      if (!file) {
        missing.push(`${rel} (missing file)`);
        continue;
      }
      if (!/peekPendingReferralId\s*\(/.test(file.source)) {
        missing.push(rel);
      }
    }
    expect(missing).toEqual([]);
  });
});
