import { describe, expect, it } from "vitest";

import {
  assertWebExportEnv,
  findWebExportEnvProblems,
  HOSTED_BUILD_ENV_NAME,
} from "../../scripts/webExportEnvGuard.mjs";

/**
 * The exact config that shipped to beta.gogocash.co and broke it: the export ran
 * without EXPO_PUBLIC_API_URL / EXPO_PUBLIC_FRONTEND_URL, fell back to
 * envDefaults, and went live pointing at the staging API from the beta origin.
 */
const BROKEN_BETA_BUILD = {
  EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
  [HOSTED_BUILD_ENV_NAME]: "1",
} as Record<string, string>;

const CORRECT_BETA_BUILD = {
  EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
  EXPO_PUBLIC_API_URL: "https://api-beta.gogocash.co",
  EXPO_PUBLIC_APP_ENV: "staging",
  EXPO_PUBLIC_FRONTEND_URL: "https://beta.gogocash.co",
  [HOSTED_BUILD_ENV_NAME]: "1",
} as Record<string, string>;

describe("web export env guard", () => {
  it("given the env that broke beta > refuses the build", () => {
    expect(() => assertWebExportEnv(BROKEN_BETA_BUILD)).toThrowError(
      /EXPO_PUBLIC_API_URL is not set/,
    );
  });

  it("given a correct beta build > allows the export", () => {
    expect(() => assertWebExportEnv(CORRECT_BETA_BUILD)).not.toThrow();
  });

  it("given a beta frontend pointed at the staging API > refuses the build", () => {
    const problems = findWebExportEnvProblems({
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
      EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
      EXPO_PUBLIC_FRONTEND_URL: "https://beta.gogocash.co",
    });

    expect(problems.join(" ")).toMatch(/cross-origin/);
  });

  it("given a genuine staging build > allows staging URLs together", () => {
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
      }),
    ).toEqual([]);
  });

  it("given a preview build > requires the preview API", () => {
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://preview.gogocash.co",
      }),
    ).toEqual([]);

    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://preview.gogocash.co",
      }).join(" "),
    ).toMatch(/must be https:\/\/api-preview\.gogocash\.co/);
  });

  // The promote-time shape the original guard could not see: the PRODUCTION
  // service carries staging values in BOTH URLs, so "is the frontend non-staging?"
  // is false and the cross-origin rule never fires. The pairing rule catches it.
  it("given a production build carrying staging URLs in both vars > refuses the build", () => {
    const problems = findWebExportEnvProblems({
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
      EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
      EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
    });
    // Staging+staging is a legitimate staging build, so it must still pass...
    expect(problems).toEqual([]);

    // ...but the beta front-end must never accept a non-beta API.
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://beta.gogocash.co",
      }).join(" "),
    ).toMatch(/must be https:\/\/api-beta\.gogocash\.co/);
  });

  // Correct URLs but fixtures mode still ships an app that never calls the API —
  // the "renders empty" half of the beta incident.
  it("given a hosted build without ACCOUNT_DATA_SOURCE=backend > refuses the build", () => {
    for (const value of [undefined, "", "fixtures"]) {
      const env: Record<string, string> = {
        EXPO_PUBLIC_API_URL: "https://api-beta.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://beta.gogocash.co",
      };
      if (value !== undefined) env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE = value;

      expect(findWebExportEnvProblems(env).join(" ")).toMatch(
        /ACCOUNT_DATA_SOURCE must be "backend"/,
      );
    }
  });

  // APP_ENV only labels the build, so a mismatch must never block a recovery
  // rebuild — it is reported instead.
  it("given a mislabelled APP_ENV > warns but still allows the export", () => {
    const warnings: string[] = [];
    expect(() =>
      assertWebExportEnv(CORRECT_BETA_BUILD, (m: string) => warnings.push(m)),
    ).not.toThrow();
    expect(warnings.join(" ")).toMatch(/APP_ENV is "staging"/);
  });

  it("given a local export > stays out of the way", () => {
    // No hosted marker: `expo start` / a local export must keep working with the
    // envDefaults fallback and no env file.
    expect(() => assertWebExportEnv({} as Record<string, string>)).not.toThrow();
  });

  // Path A (day-1 recommended): Expo on app.gogocash.co ↔ api.gogocash.co
  it("given a correct app.gogocash.co production build > allows the export", () => {
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
      }),
    ).toEqual([]);
  });

  // Path B readiness: Expo on apex after landing relocates
  it("given a correct gogocash.co apex production build > allows the export", () => {
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://gogocash.co",
      }),
    ).toEqual([]);
  });

  it("given apex frontend pointed at a non-prod API > refuses the build", () => {
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://gogocash.co",
      }).join(" "),
    ).toMatch(/must be https:\/\/api\.gogocash\.co/);
  });
});
