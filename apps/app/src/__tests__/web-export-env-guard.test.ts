import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  assertWebExportEnv,
  findWebExportEnvProblems,
  HOSTED_BUILD_ENV_NAME,
  resolveAssetLinksEnvironment,
} from "../../scripts/webExportEnvGuard.mjs";

const REPO_ROOT = path.resolve(__dirname, "../../../..");

interface BakeTarget {
  inherits: string[];
  args: Record<string, string>;
}

/** Every `target "..."` block in docker-bake.hcl, with its raw args. */
function parseBakeTargets(hcl: string): Map<string, BakeTarget> {
  const targets = new Map<string, BakeTarget>();

  for (const [, name, body] of hcl.matchAll(
    /target\s+"([^"]+)"\s*\{([\s\S]*?)\n\}/g,
  )) {
    const args: Record<string, string> = {};
    for (const [, key, value] of body.matchAll(
      /^\s*(EXPO_PUBLIC_[A-Z0-9_]+)\s*=\s*"([^"]*)"/gm,
    )) {
      args[key] = value;
    }

    const inheritsBlock = /inherits\s*=\s*\[([^\]]*)\]/.exec(body);
    const inherits = inheritsBlock
      ? [...inheritsBlock[1].matchAll(/"([^"]+)"/g)].map(([, n]) => n)
      : [];

    targets.set(name, { inherits, args });
  }

  return targets;
}

/** Bake merges `inherits` parent args under the child's own. */
function resolveArgs(
  name: string,
  targets: Map<string, BakeTarget>,
  seen = new Set<string>(),
): Record<string, string> {
  if (seen.has(name)) throw new Error(`inherits cycle at "${name}"`);
  seen.add(name);

  const target = targets.get(name);
  if (!target) throw new Error(`docker-bake.hcl has no target "${name}"`);

  const inherited = target.inherits.map((parent) =>
    resolveArgs(parent, targets, new Set(seen)),
  );
  return Object.assign({}, ...inherited, target.args);
}

/**
 * The environment each app-web bake target actually builds with: EXPO_PUBLIC_*
 * args resolved out of the real docker-bake.hcl (following `inherits`), plus the
 * hosted marker Dockerfile.web.railway sets. Parsed rather than duplicated so
 * the files cannot drift apart silently.
 *
 * Covers EVERY app-web* target, not just the cache-warm one — the deploy targets
 * (`app-web-preview`, `app-web-production`) are the ones that publish images.
 */
function bakeAppWebEnvs(): Array<[string, Record<string, string>]> {
  const hcl = readFileSync(path.join(REPO_ROOT, "docker-bake.hcl"), "utf8");
  const targets = parseBakeTargets(hcl);

  const dockerfile = readFileSync(
    path.join(REPO_ROOT, "apps/app/Dockerfile.web.railway"),
    "utf8",
  );
  const hosted = new RegExp(
    `^ENV\\s+${HOSTED_BUILD_ENV_NAME}=(\\S+)`,
    "m",
  ).exec(dockerfile);

  return [...targets.keys()]
    .filter((name) => name.startsWith("app-web"))
    .map((name) => {
      const env = resolveArgs(name, targets);
      if (hosted) env[HOSTED_BUILD_ENV_NAME] = hosted[1];
      return [name, env] as [string, Record<string, string>];
    });
}

/**
 * The exact config that shipped to beta.gogocash.co and broke it: the export ran
 * without EXPO_PUBLIC_API_URL / EXPO_PUBLIC_FRONTEND_URL, fell back to
 * envDefaults, and went live pointing at the staging API from the beta origin.
 */
const BROKEN_BETA_BUILD = {
  EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
  [HOSTED_BUILD_ENV_NAME]: "1",
} as Record<string, string>;

const LEGACY_BETA_BUILD = {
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

  it("given a legacy beta build > refuses to generate new beta URLs", () => {
    expect(() => assertWebExportEnv(LEGACY_BETA_BUILD)).toThrowError(
      /inbound compatibility aliases only/,
    );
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
        EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
        EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
      }),
    ).toEqual([]);
  });

  it("given hosted GoGoPass is enabled without a web public key > refuses the export", () => {
    const base = {
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
      EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
      EXPO_PUBLIC_APP_ENV: "staging",
      EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
      EXPO_PUBLIC_ENABLE_GOGOPASS: "1",
    };
    expect(findWebExportEnvProblems(base).join(" ")).toMatch(
      /REVENUECAT_WEB_API_KEY/,
    );
    expect(
      findWebExportEnvProblems({
        ...base,
        EXPO_PUBLIC_REVENUECAT_WEB_API_KEY: "rcb_web_public",
      }),
    ).toEqual([]);
    expect(
      findWebExportEnvProblems({
        ...base,
        EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
      }),
    ).toEqual([]);
  });

  it("given hosted GoGoPass has a wrong-platform or secret key > refuses the export", () => {
    const base = {
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
      EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
      EXPO_PUBLIC_APP_ENV: "staging",
      EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
      EXPO_PUBLIC_ENABLE_GOGOPASS: "1",
    };

    for (const unsafeKey of ["appl_ios_public", "sk_live_secret"]) {
      expect(
        findWebExportEnvProblems({
          ...base,
          EXPO_PUBLIC_REVENUECAT_WEB_API_KEY: unsafeKey,
        }).join(" "),
      ).toMatch(/must start with "rcb_"/);
    }
  });

  it("given a production GoGoPass build has a RevenueCat test key > refuses the export", () => {
    const problems = findWebExportEnvProblems({
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
      EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
      EXPO_PUBLIC_APP_ENV: "production",
      EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
      EXPO_PUBLIC_ENABLE_GOGOPASS: "1",
      EXPO_PUBLIC_REVENUECAT_WEB_API_KEY: "test_web_public",
    });

    expect(problems.join(" ")).toMatch(/test_.*production/);
  });

  it("given a non-production GoGoPass build has a RevenueCat test key > allows the export", () => {
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
        EXPO_PUBLIC_APP_ENV: "staging",
        EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
        EXPO_PUBLIC_ENABLE_GOGOPASS: "yes",
        EXPO_PUBLIC_REVENUECAT_WEB_API_KEY: "test_web_public",
      }),
    ).toEqual([]);
  });

  it("given a preview build > requires the preview API", () => {
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api-preview.gogocash.co",
        EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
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
      EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
      EXPO_PUBLIC_FRONTEND_URL: "https://app-staging.gogocash.co",
    });
    // Staging+staging is a legitimate staging build, so it must still pass...
    expect(problems).toEqual([]);

    // ...but the legacy beta front-end is no longer valid production output.
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api-staging.gogocash.co",
        EXPO_PUBLIC_FRONTEND_URL: "https://beta.gogocash.co",
      }).join(" "),
    ).toMatch(/inbound compatibility aliases only/);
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

  // APP_ENV only labels the build, so a mismatch on canonical hosts must not
  // block a recovery rebuild — it is reported instead.
  it("given a canonical build with a mislabelled APP_ENV > warns but still allows the export", () => {
    const warnings: string[] = [];
    const mislabelledCanonicalBuild = {
      EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
      EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
      EXPO_PUBLIC_APP_ENV: "staging",
      EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
      EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co",
      [HOSTED_BUILD_ENV_NAME]: "1",
    } as Record<string, string>;
    expect(() =>
      assertWebExportEnv(mislabelledCanonicalBuild, (m: string) =>
        warnings.push(m),
      ),
    ).not.toThrow();
    expect(warnings.join(" ")).toMatch(/APP_ENV is "staging"/);
  });

  it("given a local export > stays out of the way", () => {
    // No hosted marker: `expo start` / a local export must keep working with the
    // envDefaults fallback and no env file.
    expect(() =>
      assertWebExportEnv({} as Record<string, string>),
    ).not.toThrow();
  });

  // Path A (day-1 recommended): Expo on app.gogocash.co ↔ api.gogocash.co
  it("given a correct app.gogocash.co production build > allows the export", () => {
    expect(
      findWebExportEnvProblems({
        EXPO_PUBLIC_ACCOUNT_DATA_SOURCE: "backend",
        EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
        EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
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
        EXPO_PUBLIC_ENABLE_GOGOPASS: "0",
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

  /**
   * The Depot cache-warm bake builds app-web with placeholder args, and the
   * Dockerfile switches the guard on — so those placeholders have to describe a
   * coherent environment or the bake dies at `npm run export:web`. It did:
   * ACCOUNT_DATA_SOURCE was "api", not "backend". Asserting against the parsed
   * file turns a 10-minute bake failure into a one-second unit failure.
   */
  it("given docker-bake.hcl > every app-web target satisfies the hosted-build guard", () => {
    const envs = bakeAppWebEnvs();

    // Fail loudly if the parse silently matched nothing. The deploy targets are
    // the whole point of this test, so require more than the cache-warm one.
    expect(envs.map(([name]) => name)).toEqual(
      expect.arrayContaining([
        "app-web",
        "app-web-preview",
        "app-web-production",
      ]),
    );

    const offenders = envs
      .map(([name, env]) => {
        const warnings: string[] = [];
        try {
          assertWebExportEnv(env, (m: string) => warnings.push(m));
        } catch (error) {
          warnings.push((error as Error).message);
        }
        return [name, [...findWebExportEnvProblems(env), ...warnings]] as const;
      })
      .filter(([, issues]) => issues.length > 0)
      .map(([name, issues]) => `${name}: ${issues.join(" | ")}`);

    expect(offenders).toEqual([]);
  });

  // #2994: finalize-web-routes picks /.well-known/assetlinks.json from the
  // (APP_ENV, frontend host) pair and FAILS the export on anything else. Every
  // bake target must therefore resolve, and the production candidate must get
  // the production file (which never trusts the upload key).
  it("given docker-bake.hcl > every app-web target selects the assetlinks file of its lane", () => {
    const selected = Object.fromEntries(
      bakeAppWebEnvs().map(([name, env]) => [
        name,
        resolveAssetLinksEnvironment({
          appEnv: env.EXPO_PUBLIC_APP_ENV,
          frontendUrl: env.EXPO_PUBLIC_FRONTEND_URL,
        }),
      ]),
    );

    expect(selected).toMatchObject({
      "app-web": "staging",
      "app-web-preview": "staging",
      "app-web-production": "production",
    });
  });

  it("given docker-bake.hcl > every app-web target declares the vars the guard reads", () => {
    for (const [name, env] of bakeAppWebEnvs()) {
      expect(env.EXPO_PUBLIC_API_URL, name).toBeTruthy();
      expect(env.EXPO_PUBLIC_FRONTEND_URL, name).toBeTruthy();
      expect(env[HOSTED_BUILD_ENV_NAME], name).toBeTruthy();
    }
  });
});
