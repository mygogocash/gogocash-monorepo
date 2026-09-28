import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { GOGOPASS_UPSELL_COPY } from "@mobile/billing/upsell/gogoPassUpsellModel";
import { EN_VALUE_TO_KEY, MESSAGES } from "@mobile/i18n/messages";
import { buildMeBenefitLines } from "@mobile/screens/v2/me/meV2Model";

/*
 * GoGoPass subscribe and upgrade, slice B5 (brief section 10): no GoGoPass
 * string may reach a Thai or Vietnamese member in English.
 *
 * Translation is keyed by the English text itself (gogocash-i18n skill), so a
 * line with no overlay entry silently falls back to English and nothing else
 * fails. This walks every GoGoPass surface the B slices built and collects
 * each English line the way it reaches `tc()`:
 *   - `tc("...")` literals (paywall, manage view, plan change, upsell rows),
 *   - `dated("...")` literals (the Me card's date lines go through tc inside),
 *   - `template: "..."` literals (catalog templates carried with their values),
 *   - the upsell copy table and the Me card's benefit templates by value.
 * A new line in any of these files joins the check without editing this test.
 */

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function read(rel: string): string {
  return readFileSync(resolve(appRoot, rel), "utf8");
}

function sourceFiles(dir: string): string[] {
  return readdirSync(resolve(appRoot, dir))
    .filter((name) => /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name))
    .map((name) => `${dir}/${name}`)
    .sort();
}

const GOGOPASS_COPY_FILES = [
  ...sourceFiles("src/screens/v2/membership"),
  ...sourceFiles("src/billing/upsell"),
  "src/screens/v2/me/MeGoGoPassCard.tsx",
];

const LITERAL_CALLS = [
  /\btc\(\s*"((?:[^"\\]|\\.)*)"/g,
  /\bdated\(\s*"((?:[^"\\]|\\.)*)"/g,
  /\btemplate:\s*"((?:[^"\\]|\\.)*)"/g,
];

function unescape(raw: string): string {
  return JSON.parse(`"${raw}"`) as string;
}

function collectGoGoPassCopy(): Map<string, string> {
  const lines = new Map<string, string>();
  for (const file of GOGOPASS_COPY_FILES) {
    const source = read(file);
    for (const pattern of LITERAL_CALLS) {
      for (const match of source.matchAll(pattern)) {
        const line = unescape(match[1]);
        if (!lines.has(line)) lines.set(line, file);
      }
    }
  }
  for (const line of Object.values(GOGOPASS_UPSELL_COPY)) {
    if (!lines.has(line)) lines.set(line, "GOGOPASS_UPSELL_COPY");
  }
  const benefits = buildMeBenefitLines({
    active: true,
    questBoostPercent: 20,
    ratingBoostPercent: 20,
    withdrawFeeWaiverCapThb: 20,
    withdrawFeeWaiversPerMonth: 2,
  } as Parameters<typeof buildMeBenefitLines>[0]);
  for (const benefit of benefits) {
    if (!lines.has(benefit.template)) lines.set(benefit.template, "buildMeBenefitLines");
  }
  return lines;
}

/** Brand-only lines read the same in every language. */
const SAME_IN_EVERY_LOCALE = new Set(["GoGoPass"]);

function placeholders(text: string): string[] {
  return [...text.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]).sort();
}

describe("GoGoPass copy is complete in Thai and Vietnamese (slice B5)", () => {
  const copy = collectGoGoPassCopy();

  it("finds the GoGoPass surfaces and their copy", () => {
    expect(GOGOPASS_COPY_FILES).toEqual(
      expect.arrayContaining([
        "src/screens/v2/membership/MembershipV2Screen.tsx",
        "src/screens/v2/membership/membershipPaywallModel.ts",
        "src/screens/v2/membership/membershipPlanChangeModel.ts",
        "src/billing/upsell/GoGoPassUpsellRows.tsx",
        "src/screens/v2/me/MeGoGoPassCard.tsx",
      ]),
    );
    // A regex that silently stopped matching would pass every check below.
    expect(copy.size).toBeGreaterThan(150);
    expect(copy.has("Start free month")).toBe(true);
    expect(copy.has("Free trial ends on {date}")).toBe(true);
    expect(copy.has(GOGOPASS_UPSELL_COPY.withdrawFree)).toBe(true);
  });

  it("never interpolates into a tc() key, which could not resolve in any catalog", () => {
    const offenders = GOGOPASS_COPY_FILES.flatMap((file) =>
      [...read(file).matchAll(/\btc\(\s*`[^`]*\$\{/g)].map(() => file),
    );
    expect(offenders).toEqual([]);
  });

  it.each(["th", "vi"] as const)(
    "given a %s member > then every GoGoPass line has its own translation",
    (locale) => {
      const missing: string[] = [];
      for (const [line, file] of copy) {
        const key = EN_VALUE_TO_KEY.get(line);
        const translated = key ? MESSAGES[locale][key] : undefined;
        const sameAllowed = SAME_IN_EVERY_LOCALE.has(line);
        if (!translated || (translated === line && !sameAllowed)) {
          missing.push(`${file}: ${line}`);
        }
      }
      expect(missing).toEqual([]);
    },
  );

  it.each(["th", "vi"] as const)(
    "given a %s member > then every translation keeps the English placeholders",
    (locale) => {
      const drift: string[] = [];
      for (const line of copy.keys()) {
        const key = EN_VALUE_TO_KEY.get(line);
        const translated = key ? MESSAGES[locale][key] : undefined;
        if (!translated) continue;
        const expected = placeholders(line);
        const actual = placeholders(translated);
        if (expected.join(",") !== actual.join(",")) {
          drift.push(`${line} -> ${translated}`);
        }
      }
      expect(drift).toEqual([]);
    },
  );
});
