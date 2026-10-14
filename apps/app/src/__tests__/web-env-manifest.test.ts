import { describe, expect, it } from "vitest";

import {
  buildWebEnvManifest,
  ENV_MANIFEST_SCHEMA,
  serializeEnvManifest,
} from "../../scripts/webEnvManifest.mjs";

/**
 * #646 — the deployed web export must be able to say which API host it was
 * BUILT against. Grepping the bundle cannot: the production bundle carries an
 * inert `api-staging` literal (envDefaults) and the staging bundle an inert
 * `api-beta` literal (PRODUCTION_HOSTS in src/config/env.ts), so a substring
 * search reports both hosts present in a correctly built bundle.
 */
const BETA_BUILD = {
  EXPO_PUBLIC_API_URL: "https://api-beta.gogocash.co",
  EXPO_PUBLIC_FRONTEND_URL: "https://beta.gogocash.co",
  EXPO_PUBLIC_APP_ENV: "production",
  EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
} as Record<string, string>;

const BUILT_AT = new Date("2026-07-25T09:00:00.000Z");

describe("web export env manifest", () => {
  it("given a beta build > records the API host that was inlined", () => {
    const manifest = buildWebEnvManifest(BETA_BUILD, BUILT_AT);

    expect(manifest).toEqual({
      schema: ENV_MANIFEST_SCHEMA,
      app: "app-web",
      apiUrl: "https://api-beta.gogocash.co",
      frontendUrl: "https://beta.gogocash.co",
      appEnv: "production",
      accountDataSource: "backend",
      commit: null,
      builtAt: "2026-07-25T09:00:00.000Z",
    });
  });

  it("given the staging build of the same source > records the staging API host", () => {
    const manifest = buildWebEnvManifest(
      {
        ...BETA_BUILD,
        EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
        EXPO_PUBLIC_APP_ENV: "staging",
        RAILWAY_GIT_COMMIT_SHA: "0123456789abcdef0123456789abcdef01234567",
      },
      BUILT_AT,
    );

    // Same source SHA, different API host — the pair an operator compares to
    // satisfy acceptance criterion 1.
    expect(manifest.apiUrl).toBe("https://api-staging.gogocash.co");
    expect(manifest.commit).toBe("0123456789ab");
  });

  it("given a build that never received the API URL > reports null rather than a default", () => {
    // Reporting the envDefaults staging fallback here would recreate the exact
    // lie the manifest exists to prevent.
    const manifest = buildWebEnvManifest({ EXPO_PUBLIC_API_URL: "   " }, BUILT_AT);

    expect(manifest.apiUrl).toBeNull();
  });

  it("serializes to JSON the acceptance script can match on", () => {
    const text = serializeEnvManifest(buildWebEnvManifest(BETA_BUILD, BUILT_AT));

    // scripts/railway-acceptance.sh keys off this literal to tell a manifest
    // apart from the SPA index.html that nginx serves for unknown paths.
    expect(text).toContain(`"${ENV_MANIFEST_SCHEMA}"`);
    expect(text.endsWith("\n")).toBe(true);
    expect(JSON.parse(text).apiUrl).toBe("https://api-beta.gogocash.co");
  });

  /**
   * Migration program P1 step 3: DEPLOY_REVISION is the platform-neutral name
   * for the build's commit. It decides when set; with it unset the original
   * lookup runs unchanged, and a DEPLOY_REVISION that disagrees with
   * RAILWAY_GIT_COMMIT_SHA records no commit rather than a wrong one.
   */
  describe("commit (DEPLOY_REVISION dual-read)", () => {
    const SHA = "0123456789abcdef0123456789abcdef01234567";
    const OTHER = "fedcba9876543210fedcba9876543210fedcba98";

    it.each([
      ["only RAILWAY_GIT_COMMIT_SHA", { RAILWAY_GIT_COMMIT_SHA: SHA }, "0123456789ab"],
      ["only DEPLOY_REVISION", { DEPLOY_REVISION: SHA }, "0123456789ab"],
      [
        "both, agreeing",
        { DEPLOY_REVISION: SHA, RAILWAY_GIT_COMMIT_SHA: SHA },
        "0123456789ab",
      ],
      [
        "DEPLOY_REVISION over GITHUB_SHA",
        { DEPLOY_REVISION: SHA, GITHUB_SHA: OTHER },
        "0123456789ab",
      ],
      [
        "an empty Docker ARG for Railway's name, as before",
        { RAILWAY_GIT_COMMIT_SHA: "", GITHUB_SHA: OTHER },
        null,
      ],
      [
        "a blank DEPLOY_REVISION (unset), as before",
        { DEPLOY_REVISION: "  ", GITHUB_SHA: OTHER },
        "fedcba987654",
      ],
      [
        "a DEPLOY_REVISION that disagrees with RAILWAY_GIT_COMMIT_SHA",
        { DEPLOY_REVISION: SHA, RAILWAY_GIT_COMMIT_SHA: OTHER },
        null,
      ],
    ])("given %s > then commit is %j", (_label, env, expected) => {
      expect(buildWebEnvManifest({ ...BETA_BUILD, ...env }, BUILT_AT).commit).toBe(
        expected,
      );
    });
  });
});
