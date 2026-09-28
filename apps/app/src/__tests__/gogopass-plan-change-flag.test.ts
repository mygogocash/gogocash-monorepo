import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isGoGoPassPlanChangeEnabled,
  resolveGoGoPassPlanChangeEnabled,
} from "@mobile/billing/gogopassPlanChangeFlag";

/*
 * EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE (brief section 9, slice B3) is a NEW
 * flag, so it is fail-CLOSED: only the literal "1" turns in-app plan change
 * on. An omitted EAS env or Docker ARG can never open a store sheet that
 * changes what a paying member is billed.
 */
describe("GoGoPass plan-change flag", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    [undefined, false],
    ["", false],
    ["0", false],
    ["true", false],
    ["yes", false],
    [" 1", false],
    ["1", true],
  ] as const)("resolves %j to %s", (value, expected) => {
    expect(resolveGoGoPassPlanChangeEnabled(value)).toBe(expected);
  });

  it("reads the build-time env", () => {
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE", "1");
    expect(isGoGoPassPlanChangeEnabled()).toBe(true);
    vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE", "0");
    expect(isGoGoPassPlanChangeEnabled()).toBe(false);
  });

  it("reads process.env by its literal name, so Metro can inline it", () => {
    const source = readFileSync(
      resolve(dirname(fileURLToPath(import.meta.url)), "../billing/gogopassPlanChangeFlag.ts"),
      "utf8",
    );
    expect(source).toContain("process.env.EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE");
    expect(source).toMatch(/value === "1"/);
  });
});

/*
 * Delivery pins (brief section 9: "Pin in every eas.json profile and
 * Dockerfile ARG"). The flag fails closed, so these pins do not change what
 * ships today; they make every build's state explicit so a profile flipped to
 * "1" by accident is a reviewed diff, and they let Metro see the flag on web.
 */
describe("GoGoPass plan-change flag delivery pins", () => {
  const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
  const repoRoot = resolve(appRoot, "../..");
  const read = (path: string) => readFileSync(resolve(appRoot, path), "utf8");
  const FLAG = "EXPO_PUBLIC_ENABLE_GOGOPASS_PLAN_CHANGE";

  it('pins "0" in every eas.json base profile, so every profile resolves to "0"', () => {
    const easJson = JSON.parse(read("eas.json")) as {
      build: Record<string, { extends?: string; env?: Record<string, string> }>;
    };
    const resolveEnv = (profile: string, seen: string[] = []): Record<string, string> => {
      const entry = easJson.build[profile];
      if (!entry || seen.includes(profile)) throw new Error(`bad profile chain: ${profile}`);
      const inherited = entry.extends ? resolveEnv(entry.extends, [...seen, profile]) : {};
      return { ...inherited, ...(entry.env ?? {}) };
    };
    for (const [profile, entry] of Object.entries(easJson.build)) {
      if (!entry.extends) expect({ profile, value: entry.env?.[FLAG] }).toEqual({ profile, value: "0" });
      expect({ profile, value: resolveEnv(profile)[FLAG] }).toEqual({ profile, value: "0" });
    }
  });

  it.each(["Dockerfile.web.railway", "Dockerfile.web.depot"])(
    "%s declares ARG=0 and passes it to the web export",
    (dockerfile) => {
      const source = read(dockerfile);
      expect(source).toMatch(new RegExp(`^ARG ${FLAG}=0$`, "m"));
      expect(source).toContain(`${FLAG}=$${FLAG}`);
    },
  );

  it("is documented in .env.example and managed by the Railway apply script", () => {
    // Pinned off explicitly (brief section 9), not only mentioned.
    expect(read(".env.example")).toMatch(new RegExp(`^${FLAG}=0$`, "m"));
    const script = readFileSync(resolve(repoRoot, "scripts/railway-apply-secrets.sh"), "utf8");
    expect(script).toMatch(new RegExp(`^  ${FLAG}$`, "m"));
    expect(readFileSync(resolve(repoRoot, "docs/railway-env-matrix.md"), "utf8")).toContain(FLAG);
  });
});
