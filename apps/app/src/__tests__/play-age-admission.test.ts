import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it, vi } from "vitest";

import {
  PLAY_ADULT_AGE,
  PLAY_AGE_MINOR_REFUSED_COPY,
  PLAY_AGE_VERIFICATION_REQUIRED_COPY,
  PLAY_AGE_VERIFICATION_STORE_URL,
  playAgeAdmissionTelemetry,
  presentPlayAgeAdmission,
  resolvePlayAgeAdmission,
  toPlayAgeRangeBounds,
} from "@mobile/auth/playAgeAdmission";
import { checkPlayAgeAdmission } from "@mobile/auth/playAgeSignals";
import { translateCopy } from "@mobile/i18n/messages";
import { readCustomerAuthSources } from "../test-support/customerAuthSource";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

function readMobileFile(relativePath: string): string {
  return readFileSync(path.join(mobileRoot, relativePath), "utf8");
}

describe("resolvePlayAgeAdmission", () => {
  it("refuses SHARED default minor bands (0–12, 13–15, 16–17)", () => {
    expect(
      resolvePlayAgeAdmission({
        range: { lowerBound: 0, upperBound: 12 },
        status: "SHARED",
      }),
    ).toEqual({ action: "refuse_minor" });
    expect(
      resolvePlayAgeAdmission({
        range: { lowerBound: 13, upperBound: 15 },
        status: "SHARED",
      }),
    ).toEqual({ action: "refuse_minor" });
    expect(
      resolvePlayAgeAdmission({
        range: { lowerBound: 16, upperBound: 17 },
        status: "SHARED",
      }),
    ).toEqual({ action: "refuse_minor" });
  });

  it("refuses SHARED when only the upper bound proves under 18", () => {
    expect(
      resolvePlayAgeAdmission({
        range: { lowerBound: null, upperBound: 17 },
        status: "SHARED",
      }),
    ).toEqual({ action: "refuse_minor" });
  });

  it("refuses SHARED when the highest band starts below 18", () => {
    expect(
      resolvePlayAgeAdmission({
        range: { lowerBound: 16, upperBound: null },
        status: "SHARED",
      }),
    ).toEqual({ action: "refuse_minor" });
  });

  it("allows the default 18+ open band (lower 18, upper null)", () => {
    expect(
      resolvePlayAgeAdmission({
        range: { lowerBound: PLAY_ADULT_AGE, upperBound: null },
        status: "SHARED",
      }),
    ).toEqual({ action: "allow" });
  });

  it("allows a closed band that is still 18+", () => {
    expect(
      resolvePlayAgeAdmission({
        range: { lowerBound: 18, upperBound: 18 },
        status: "SHARED",
      }),
    ).toEqual({ action: "allow" });
  });

  it("skips SHARED with both bounds null so the 20+ checkbox remains the gate", () => {
    expect(
      resolvePlayAgeAdmission({
        range: { lowerBound: null, upperBound: null },
        status: "SHARED",
      }),
    ).toEqual({ action: "skip" });
  });

  it("skips NOT_SHARED instead of treating it as a minor or as analytics", () => {
    expect(
      resolvePlayAgeAdmission({
        range: { lowerBound: null, upperBound: null },
        status: "NOT_SHARED",
      }),
    ).toEqual({ action: "skip" });
  });

  it("skips a missing Play status (iOS, web, or unavailable module)", () => {
    expect(
      resolvePlayAgeAdmission({
        range: null,
        status: null,
      }),
    ).toEqual({ action: "skip" });
  });

  it("sends VERIFICATION_REQUIRED to the Play Store instead of creating an account", () => {
    expect(
      resolvePlayAgeAdmission({
        range: null,
        status: "VERIFICATION_REQUIRED",
      }),
    ).toEqual({ action: "verification_required" });
  });
});

describe("presentPlayAgeAdmission", () => {
  it("does not block allow or skip", () => {
    expect(presentPlayAgeAdmission({ action: "allow" })).toEqual({
      blocked: false,
      copy: null,
      playStoreUrl: null,
    });
    expect(presentPlayAgeAdmission({ action: "skip" })).toEqual({
      blocked: false,
      copy: null,
      playStoreUrl: null,
    });
  });

  it("blocks minors with adult-only copy and no store handoff", () => {
    expect(presentPlayAgeAdmission({ action: "refuse_minor" })).toEqual({
      blocked: true,
      copy: PLAY_AGE_MINOR_REFUSED_COPY,
      playStoreUrl: null,
    });
  });

  it("blocks verification-required with a Play Store account URL", () => {
    expect(presentPlayAgeAdmission({ action: "verification_required" })).toEqual({
      blocked: true,
      copy: PLAY_AGE_VERIFICATION_REQUIRED_COPY,
      playStoreUrl: PLAY_AGE_VERIFICATION_STORE_URL,
    });
    expect(PLAY_AGE_VERIFICATION_STORE_URL).toBe(
      "https://play.google.com/store/account",
    );
  });
});

describe("playAgeAdmissionTelemetry", () => {
  it("emits only the admission action — never bounds, source, or install id", () => {
    const payload = playAgeAdmissionTelemetry({ action: "refuse_minor" });
    expect(payload).toEqual({ play_age_admission: "refuse_minor" });
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toMatch(/lowerBound|upperBound|ageRangeSource|installId|TIER_/i);
  });
});

describe("toPlayAgeRangeBounds", () => {
  it("keeps only inclusive bounds and drops Play metadata", () => {
    expect(
      toPlayAgeRangeBounds({
        ageRangeSource: "TIER_D",
        installId: "abc123xyz789",
        lowerBound: 18,
        significantChangeStatus: "APPROVED",
        upperBound: null,
      }),
    ).toEqual({ lowerBound: 18, upperBound: null });
    expect(
      Object.keys(
        toPlayAgeRangeBounds({
          ageRangeSource: "TIER_B",
          installId: "supervised",
          lowerBound: 13,
          upperBound: 15,
        }),
      ).sort(),
    ).toEqual(["lowerBound", "upperBound"]);
  });
});

describe("checkPlayAgeAdmission", () => {
  it("skips iOS so Option B never needs declared-age-range", async () => {
    const requestAccess = vi.fn();
    const requestRange = vi.fn();
    await expect(
      checkPlayAgeAdmission({
        platform: "ios",
        requestAccess,
        requestRange,
      }),
    ).resolves.toEqual({ action: "skip" });
    expect(requestAccess).not.toHaveBeenCalled();
    expect(requestRange).not.toHaveBeenCalled();
  });

  it("skips web", async () => {
    const requestAccess = vi.fn();
    const requestRange = vi.fn();
    await expect(
      checkPlayAgeAdmission({
        platform: "web",
        requestAccess,
        requestRange,
      }),
    ).resolves.toEqual({ action: "skip" });
    expect(requestAccess).not.toHaveBeenCalled();
  });

  it("requests a range only after SHARED", async () => {
    const requestRange = vi.fn(async () => ({
      lowerBound: 18,
      upperBound: null,
    }));
    await expect(
      checkPlayAgeAdmission({
        platform: "android",
        requestAccess: async () => "SHARED",
        requestRange,
      }),
    ).resolves.toEqual({ action: "allow" });
    expect(requestRange).toHaveBeenCalledTimes(1);
  });

  it("does not request a range on NOT_SHARED", async () => {
    const requestRange = vi.fn();
    await expect(
      checkPlayAgeAdmission({
        platform: "android",
        requestAccess: async () => "NOT_SHARED",
        requestRange,
      }),
    ).resolves.toEqual({ action: "skip" });
    expect(requestRange).not.toHaveBeenCalled();
  });

  it("does not request a range on VERIFICATION_REQUIRED", async () => {
    const requestRange = vi.fn();
    await expect(
      checkPlayAgeAdmission({
        platform: "android",
        requestAccess: async () => "VERIFICATION_REQUIRED",
        requestRange,
      }),
    ).resolves.toEqual({ action: "verification_required" });
    expect(requestRange).not.toHaveBeenCalled();
  });

  it("skips when Play Age Signals is missing or throws (old binary / OTA)", async () => {
    await expect(
      checkPlayAgeAdmission({
        platform: "android",
        requestAccess: async () => {
          throw new Error("ERR_AGE_RANGE_TASK_CANCELLED");
        },
        requestRange: vi.fn(),
      }),
    ).resolves.toEqual({ action: "skip" });
  });
});

describe("Play Age Signals copy", () => {
  it("ships Thai and Vietnamese for the create-account refusals", () => {
    expect(translateCopy(PLAY_AGE_MINOR_REFUSED_COPY, "th")).not.toBe(
      PLAY_AGE_MINOR_REFUSED_COPY,
    );
    expect(translateCopy(PLAY_AGE_MINOR_REFUSED_COPY, "vi")).not.toBe(
      PLAY_AGE_MINOR_REFUSED_COPY,
    );
    expect(translateCopy(PLAY_AGE_VERIFICATION_REQUIRED_COPY, "th")).not.toBe(
      PLAY_AGE_VERIFICATION_REQUIRED_COPY,
    );
    expect(translateCopy(PLAY_AGE_VERIFICATION_REQUIRED_COPY, "vi")).not.toBe(
      PLAY_AGE_VERIFICATION_REQUIRED_COPY,
    );
  });
});

describe("Play Age Signals wiring contract", () => {
  it("depends on expo-age-range and keeps it off iOS autolinking", () => {
    const pkg = JSON.parse(readMobileFile("package.json")) as {
      dependencies?: Record<string, string>;
      expo?: { autolinking?: { ios?: { exclude?: string[] } } };
    };
    expect(pkg.dependencies?.["expo-age-range"]).toMatch(/^[\^~]?58\./);
    expect(pkg.expo?.autolinking?.ios?.exclude).toContain("expo-age-range");
  });

  it("does not add the iOS declared-age-range entitlement", () => {
    const appConfig = readMobileFile("app.config.js");
    expect(appConfig).not.toMatch(/declared-age-range/);
    expect(appConfig).not.toMatch(/com\.apple\.developer\.declared-age-range/);
  });

  it("never sends Play age bands to PostHog from the admission modules", () => {
    const admission = readMobileFile("src/auth/playAgeAdmission.ts");
    const signals = readMobileFile("src/auth/playAgeSignals.ts");
    for (const source of [admission, signals]) {
      expect(source).not.toMatch(/from ["']posthog/i);
      expect(source).not.toMatch(/require\(["']posthog/i);
      expect(source).not.toContain("capture(");
      expect(source).not.toContain("track(");
    }
    expect(admission).toContain("play_age_admission");
    expect(admission).not.toContain("ageRangeSource");
    expect(admission).not.toContain("installId");
  });

  it("gates Android create-account before provider calls, and keeps the 20+ checkbox", () => {
    const screen = readCustomerAuthSources(mobileRoot);
    expect(screen).toContain("blockCreateAccountIfPlayAgeRequires");
    expect(screen).toContain("checkPlayAgeAdmission");
    expect(screen).toContain("webAuthPage.ageAttestationLabel");
    expect(screen).toContain("ageAttested");
  });

  it("pins Age Signals as Play 18+ admission, not a Families mixed-audience screen", () => {
    const declarations = readMobileFile("store/play/DECLARATIONS.md");
    expect(declarations).toMatch(/Play Age Signals/);
    expect(declarations).toMatch(/18 and over/);
    expect(declarations).toMatch(/Restrict Minor Access/);
    expect(declarations).not.toMatch(/Neutral Age Screen is required/);
  });
});
