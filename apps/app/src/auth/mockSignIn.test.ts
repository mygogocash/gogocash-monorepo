import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  resolveMockSignInEnabled,
  type MockSignInConfig,
} from "./mockSignIn";

const LOCAL_TOKEN = "header.payload.signature";

function config(overrides: Partial<MockSignInConfig> = {}): MockSignInConfig {
  return {
    apiUrl: "http://localhost:8080",
    enabledFlag: "1",
    production: false,
    token: LOCAL_TOKEN,
    ...overrides,
  };
}

/**
 * Mock sign-in is an authentication bypass. Every test here exists to prove it
 * cannot activate outside a local developer machine — the default must be OFF
 * and each guard must be independently sufficient to disable it.
 */
describe("resolveMockSignInEnabled — fails closed", () => {
  it("given the flag is unset > then disabled (the flag must be opt-in, never fail-open)", () => {
    expect(resolveMockSignInEnabled(config({ enabledFlag: undefined }))).toBe(
      false,
    );
  });

  it("given the flag is empty or any value other than \"1\" > then disabled", () => {
    for (const flag of ["", "0", "true", "yes", "TRUE", " 1", "1 ", "01"]) {
      expect(resolveMockSignInEnabled(config({ enabledFlag: flag }))).toBe(
        false,
      );
    }
  });

  it("given no mock token is configured > then disabled even with the flag on", () => {
    expect(resolveMockSignInEnabled(config({ token: undefined }))).toBe(false);
    expect(resolveMockSignInEnabled(config({ token: "" }))).toBe(false);
    expect(resolveMockSignInEnabled(config({ token: "   " }))).toBe(false);
  });

  it("given a production build > then disabled even with flag and token", () => {
    expect(resolveMockSignInEnabled(config({ production: true }))).toBe(false);
  });

  it("given a non-local API host > then disabled (blocks staging, previews and prod)", () => {
    for (const apiUrl of [
      "https://api.gogocash.co",
      "https://staging-api.gogocash.co",
      "https://gogocash-api-preview.up.railway.app",
      "http://198.51.100.7:8080",
    ]) {
      expect(resolveMockSignInEnabled(config({ apiUrl }))).toBe(false);
    }
  });

  it("given a malformed API url > then disabled", () => {
    expect(resolveMockSignInEnabled(config({ apiUrl: "not a url" }))).toBe(
      false,
    );
  });

  it("given every guard satisfied on a local host > then enabled", () => {
    for (const apiUrl of [
      "http://localhost:8080",
      "http://127.0.0.1:8080",
      "http://10.0.2.2:8080",
      "http://192.168.1.20:8080",
    ]) {
      expect(resolveMockSignInEnabled(config({ apiUrl }))).toBe(true);
    }
  });
});

describe("mock sign-in source contract", () => {
  const source = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "mockSignIn.ts"),
    "utf8",
  );

  it("never routes its flag through the fail-open feature-flag helper", () => {
    // resolveFeatureEnabled treats an UNSET value as enabled. Reaching for it
    // here would ship the bypass on any build that forgot the variable.
    // Checked as usage, not as a mention — the module documents why it abstains.
    const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).not.toMatch(/from\s+["'].*featureFlags["']/);
    expect(code).not.toMatch(/resolveFeatureEnabled\s*\(/);
    // and the flag is compared to an explicit opt-in value
    expect(code).toContain('enabledFlag !== "1"');
  });

  it("hardcodes no token — the credential must come from the environment", () => {
    // A JWT has two dots; three base64url segments. None may be literal here.
    expect(source).not.toMatch(/eyJ[A-Za-z0-9_-]{8,}\./);
  });
});
