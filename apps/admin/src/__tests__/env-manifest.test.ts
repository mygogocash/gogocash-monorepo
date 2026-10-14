import { describe, expect, it } from "vitest";

import {
  buildAdminEnvManifest,
  ENV_MANIFEST_SCHEMA,
  findAdminEnvProblems,
  serializeEnvManifest,
} from "../../scripts/envManifest.mjs";

/**
 * #646 — admin-beta.gogocash.co was able to read and write the STAGING API
 * because Railway re-served an image built in the staging environment and
 * NEXT_PUBLIC_API_URL is inlined by Next at build time. The manifest lets the
 * release guard ask the deployed artifact which API it was built against
 * instead of inferring it from service variables that prove nothing.
 */
const BUILT_AT = new Date("2026-07-25T09:00:00.000Z");

describe("admin env manifest", () => {
  it("given a historical beta build > records the API host for incident evidence", () => {
    const manifest = buildAdminEnvManifest(
      {
        NEXT_PUBLIC_API_URL: "https://api-beta.gogocash.co",
        NEXT_PUBLIC_APP_URL: "https://beta.gogocash.co",
      },
      BUILT_AT,
    );

    expect(manifest).toEqual({
      schema: ENV_MANIFEST_SCHEMA,
      app: "admin",
      apiUrl: "https://api-beta.gogocash.co",
      appUrl: "https://beta.gogocash.co",
      commit: null,
      builtAt: "2026-07-25T09:00:00.000Z",
    });
  });

  it("rejects beta hosts as new admin build output", () => {
    expect(
      findAdminEnvProblems({
        NEXT_PUBLIC_API_URL: "https://api-beta.gogocash.co",
        NEXT_PUBLIC_APP_URL: "https://beta.gogocash.co",
        NEXTAUTH_URL: "https://admin-beta.gogocash.co",
      }).join(" "),
    ).toMatch(/inbound compatibility aliases only/);

    expect(
      findAdminEnvProblems({
        NEXT_PUBLIC_API_URL: "https://api.gogocash.co",
        NEXT_PUBLIC_APP_URL: "https://app.gogocash.co",
        NEXTAUTH_URL: "https://admin.gogocash.co",
      }),
    ).toEqual([]);
  });

  it("given a staging-built image > records the staging API host, which is what makes reuse detectable", () => {
    const manifest = buildAdminEnvManifest(
      {
        NEXT_PUBLIC_API_URL: "https://api-staging.gogocash.co",
        RAILWAY_GIT_COMMIT_SHA: "0123456789abcdef0123456789abcdef01234567",
      },
      BUILT_AT,
    );

    expect(manifest.apiUrl).toBe("https://api-staging.gogocash.co");
    expect(manifest.appUrl).toBeNull();
    expect(manifest.commit).toBe("0123456789ab");
  });

  it("uses the same schema literal the acceptance script matches on", () => {
    const text = serializeEnvManifest(buildAdminEnvManifest({}, BUILT_AT));

    expect(ENV_MANIFEST_SCHEMA).toBe("gogocash.env-manifest/1");
    expect(text).toContain(`"${ENV_MANIFEST_SCHEMA}"`);
    expect(JSON.parse(text).apiUrl).toBeNull();
  });

  /**
   * Migration program P1 step 3, mirrored from the web export: DEPLOY_REVISION is
   * the platform-neutral name for the build's commit. It decides when set; with
   * it unset the original lookup runs unchanged, and a DEPLOY_REVISION that
   * disagrees with RAILWAY_GIT_COMMIT_SHA records no commit rather than a wrong one.
   */
  describe("commit (DEPLOY_REVISION dual-read)", () => {
    const SHA = "0123456789abcdef0123456789abcdef01234567";
    const OTHER = "fedcba9876543210fedcba9876543210fedcba98";

    it.each([
      [
        "only RAILWAY_GIT_COMMIT_SHA",
        { RAILWAY_GIT_COMMIT_SHA: SHA },
        "0123456789ab",
      ],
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
      expect(buildAdminEnvManifest(env, BUILT_AT).commit).toBe(expected);
    });
  });
});
