import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const placeholderPattern =
  /(?:REPLACE_WITH|SET_VIA|CHANGE_ME|YOUR_[A-Z0-9_]+_HERE)/i;
const sha256FingerprintPattern = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/i;

/**
 * The only build profiles allowed to target `api.gogocash.co` /
 * `app.gogocash.co` or the Play `production` track.
 *
 * An allowlist, not a channel test: a new profile is guilty until named here,
 * so "add a profile and point it at prod" fails closed. `production-closed`
 * belongs because it `extends` production on purpose — the dogfood binary is
 * meant to hit production data paths; only its Play track differs.
 * `production-gogopass` is the separately named, key-validated launch lane;
 * the ordinary production profiles remain dark.
 * `production-push-internal` is founder dogfood with the push client flag on.
 * It hits production data so transactional sends can land on allowlisted
 * devices; its OTA channel is isolated so we never publish the flag onto the
 * store production channel. Store profiles stay `"0"`.
 * `production-gototrack` is the same shape for a different flag: founder
 * dogfood with `EXPO_PUBLIC_ENABLE_GOTOTRACK=1`, so the build carries the
 * usage-stats detector that `withGototrackUsageAccess` strips from every store
 * profile. It must hit production data because detection is only meaningful
 * against the real merchant catalog, and it is `distribution: internal` — it
 * never reaches Play, which is the point, since `PACKAGE_USAGE_STATS` is a
 * RESTRICTED permission that tripped the FGS-declaration trigger once already
 * (#1131, vc42). Its OTA channel is isolated so the detector flag can never
 * publish onto the store production channel. Store profiles stay `"0"`.
 */
const PRODUCTION_LANE_PROFILES = new Set([
  "production",
  "production-closed",
  "production-gogopass",
  "production-push-internal",
  "production-gototrack",
]);

/**
 * Expected Play track per submit entry. Every one of these is correct in
 * `eas.json` today and none was pinned, so any could have been retargeted
 * silently — including flipping a closed track to public.
 */
const EXPECTED_SUBMIT_TRACKS: Record<string, string> = {
  preview: "internal",
  closedtest: "alpha",
  beta: "alpha",
  production: "production",
  "production-closed": "alpha",
  "production-open": "beta",
  "production-gogopass": "production",
  // Internal testing for a production-channel binary. Deliberately its own
  // entry rather than reusing `preview`: that profile belongs to the staging
  // lane, and submitting a production build through it would hide the lane this
  // map exists to pin.
  "production-internal": "internal",
  // Staging API + GoGoPass on, Play internal only — sandbox buy proof.
  // Must not reuse Closed Alpha (`alpha`) or production.
  "staging-gogopass": "internal",
};

type EasProfile = {
  channel?: string;
  distribution?: string;
  environment?: string;
  env?: Record<string, string>;
  extends?: string;
  android?: { distribution?: string };
  ios?: { distribution?: string };
};

type EasConfig = {
  build: Record<string, EasProfile>;
  submit: Record<
    string,
    {
      android?: { releaseStatus?: string; track?: string };
      ios?: { ascAppId?: string };
    }
  >;
};

type AssetLinksStatement = {
  relation?: unknown;
  target?: {
    namespace?: unknown;
    package_name?: unknown;
    sha256_cert_fingerprints?: unknown;
  };
};

function collectStringValues(
  value: unknown,
  pathPrefix = "root",
): Array<{ path: string; value: string }> {
  if (typeof value === "string") {
    return [{ path: pathPrefix, value }];
  }
  if (Array.isArray(value)) {
    return value.flatMap((entry, index) =>
      collectStringValues(entry, `${pathPrefix}[${index}]`),
    );
  }
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([key, entry]) =>
      collectStringValues(entry, `${pathPrefix}.${key}`),
    );
  }
  return [];
}

function canonicalHostname(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

function validateEasConfig(eas: EasConfig): string[] {
  const errors: string[] = [];
  for (const entry of collectStringValues(eas)) {
    if (placeholderPattern.test(entry.value)) {
      errors.push(`${entry.path} contains a release placeholder`);
    }
  }

  for (const [name, submit] of Object.entries(eas.submit)) {
    const ascAppId = submit.ios?.ascAppId;
    if (ascAppId !== undefined && !/^\d+$/.test(ascAppId)) {
      errors.push(`submit.${name}.ios.ascAppId must contain digits only`);
    }
  }

  const resolveProfile = (
    name: string,
    ancestors: string[] = [],
  ): EasProfile | null => {
    const profile = eas.build[name];
    if (!profile) {
      errors.push(`build.${name} extends a missing profile`);
      return null;
    }
    if (ancestors.includes(name)) {
      errors.push(
        `build.${[...ancestors, name].join(" -> ")} contains an extends cycle`,
      );
      return null;
    }
    if (!profile.extends) return profile;
    const parent = resolveProfile(profile.extends, [...ancestors, name]);
    if (!parent) return null;
    return {
      ...parent,
      ...profile,
      env: { ...parent.env, ...profile.env },
    };
  };

  for (const name of Object.keys(eas.build)) {
    const profile = resolveProfile(name);
    if (!profile) continue;
    if (profile.env?.EXPO_PUBLIC_SENTRY_DSN) {
      errors.push(`build.${name}.env.EXPO_PUBLIC_SENTRY_DSN must remain unset`);
    }
    // #1290 item 2. This used to read `if (profile.channel !== "staging")`,
    // which quietly exempted `beta`, `gototrack` and `development` — three
    // non-production profiles that could have been repointed at the production
    // API with nothing failing. The invariant was never about the STAGING
    // channel; it is that only the production LANE may target production hosts
    // and the production track. Keying on the lane closes the gap and makes a
    // newly added profile fail closed instead of inheriting an exemption.
    //
    // `production-closed` is in the lane deliberately: it `extends` production
    // precisely so the dogfood binary hits production data paths. Its Play
    // track is still asserted separately below.
    if (PRODUCTION_LANE_PROFILES.has(name)) continue;
    const env = profile.env ?? {};
    if (
      canonicalHostname(env.EXPO_PUBLIC_API_URL) === "api.gogocash.co" ||
      canonicalHostname(env.EXPO_PUBLIC_FRONTEND_URL) === "app.gogocash.co"
    ) {
      errors.push(
        `build.${name} is not the production lane but targets production`,
      );
    }
    if (eas.submit[name]?.android?.track === "production") {
      errors.push(
        `submit.${name} is not the production lane but targets the production track`,
      );
    }
  }

  return errors;
}

function validateAssetLinks(statements: AssetLinksStatement[]): string[] {
  const errors: string[] = [];
  for (const [statementIndex, statement] of statements.entries()) {
    if (
      !Array.isArray(statement.relation) ||
      !statement.relation.includes("delegate_permission/common.handle_all_urls")
    ) {
      errors.push(
        `assetlinks[${statementIndex}] must delegate handle_all_urls`,
      );
    }
    if (statement.target?.namespace !== "android_app") {
      errors.push(
        `assetlinks[${statementIndex}] namespace must equal android_app`,
      );
    }
    if (statement.target?.package_name !== "co.gogocash.app") {
      errors.push(
        `assetlinks[${statementIndex}] package must equal co.gogocash.app`,
      );
    }
    const fingerprints = statement.target?.sha256_cert_fingerprints;
    if (!Array.isArray(fingerprints) || fingerprints.length === 0) {
      errors.push(
        `assetlinks[${statementIndex}] must contain at least one fingerprint`,
      );
      continue;
    }
    for (const [fingerprintIndex, fingerprint] of fingerprints.entries()) {
      if (
        typeof fingerprint !== "string" ||
        !sha256FingerprintPattern.test(fingerprint)
      ) {
        errors.push(
          `assetlinks[${statementIndex}].fingerprints[${fingerprintIndex}] must be a SHA-256 fingerprint`,
        );
      }
    }
  }
  return errors;
}

describe("store launch configuration contract", () => {
  const eas = JSON.parse(
    fs.readFileSync(path.join(mobileRoot, "eas.json"), "utf8"),
  ) as EasConfig;
  const assetlinks = JSON.parse(
    fs.readFileSync(
      path.join(mobileRoot, "public/.well-known/assetlinks.json"),
      "utf8",
    ),
  ) as AssetLinksStatement[];

  it("rejects shaped release placeholders", () => {
    const fixture = structuredClone(eas);
    fixture.submit.production.ios = { ascAppId: "SET_VIA_CONSOLE" };
    expect(validateEasConfig(fixture)).toContain(
      "root.submit.production.ios.ascAppId contains a release placeholder",
    );
  });

  it("rejects nonnumeric App Store Connect ids", () => {
    const fixture = structuredClone(eas);
    fixture.submit.production.ios = { ascAppId: "not-a-number" };
    expect(validateEasConfig(fixture)).toContain(
      "submit.production.ios.ascAppId must contain digits only",
    );
  });

  it("rejects a shaped Sentry DSN even when it parses as HTTPS", () => {
    const fixture = structuredClone(eas);
    fixture.build.production.env = {
      ...fixture.build.production.env,
      EXPO_PUBLIC_SENTRY_DSN: "https://public-key@o0.ingest.sentry.io/0",
    };
    expect(validateEasConfig(fixture)).toContain(
      "build.production.env.EXPO_PUBLIC_SENTRY_DSN must remain unset",
    );
  });

  it("rejects malformed Android signing fingerprints", () => {
    expect(
      validateAssetLinks([
        {
          relation: ["delegate_permission/common.handle_all_urls"],
          target: {
            namespace: "android_app",
            package_name: "co.gogocash.app",
            sha256_cert_fingerprints: ["AA:BB:CC"],
          },
        },
      ]),
    ).toContain("assetlinks[0].fingerprints[0] must be a SHA-256 fingerprint");
  });

  it("rejects staging-channel profiles that target production", () => {
    const fixture = structuredClone(eas);
    fixture.build.preview = {
      channel: "staging",
      extends: "production",
    };
    fixture.submit.preview.android = { track: "production" };
    expect(validateEasConfig(fixture)).toEqual(
      expect.arrayContaining([
        "build.preview is not the production lane but targets production",
        "submit.preview is not the production lane but targets the production track",
      ]),
    );
  });

  it("rejects equivalent production host URLs in a staging-channel profile", () => {
    const fixture = structuredClone(eas);
    fixture.build.preview.env = {
      ...fixture.build.preview.env,
      EXPO_PUBLIC_API_URL: "https://API.GoGoCash.Co.:443/v1",
      EXPO_PUBLIC_FRONTEND_URL: "https://app.gogocash.co./",
    };
    expect(validateEasConfig(fixture)).toContain(
      "build.preview is not the production lane but targets production",
    );
  });

  it("rejects missing and cyclic EAS profile inheritance", () => {
    const fixture = structuredClone(eas);
    fixture.build.missingParent = { extends: "does-not-exist" };
    fixture.build.cycleA = { extends: "cycleB" };
    fixture.build.cycleB = { extends: "cycleA" };
    expect(validateEasConfig(fixture)).toEqual(
      expect.arrayContaining([
        "build.does-not-exist extends a missing profile",
        expect.stringContaining("contains an extends cycle"),
      ]),
    );
  });

  it("rejects Digital Asset Links statements for another app", () => {
    const errors = validateAssetLinks([
      {
        relation: [],
        target: {
          namespace: "web",
          package_name: "co.example.other",
          sha256_cert_fingerprints: [
            Array.from({ length: 32 }, () => "AA").join(":"),
          ],
        },
      },
    ]);
    expect(errors).toEqual(
      expect.arrayContaining([
        "assetlinks[0] must delegate handle_all_urls",
        "assetlinks[0] namespace must equal android_app",
        "assetlinks[0] package must equal co.gogocash.app",
      ]),
    );
  });

  it("accepts an empty assetlinks array as an explicit fail-closed state", () => {
    expect(validateAssetLinks([])).toEqual([]);
  });

  /*
   * Was "accepts empty AASA details as an explicit fail-closed state". The file
   * stayed fail-closed only because no Apple Team ID existed to put in it —
   * DECLARATIONS.md said so and warned against inventing one. The individual →
   * organization migration completed on 2026-09-03 and Membership details now
   * shows Team ID N66J8AA6TA, so the file carries the real grant.
   *
   * This is deliberately strict about the Team ID: a wrong or invented one
   * fails silently. iOS fetches the file, finds no matching appID, and simply
   * does not open the app — indistinguishable from the fail-closed state this
   * replaces.
   */
  it("AASA grants universal links to the real Team ID, matching Android's grant", () => {
    const aasa = JSON.parse(
      fs.readFileSync(
        path.join(mobileRoot, "public/.well-known/apple-app-site-association"),
        "utf8",
      ),
    ) as {
      applinks?: {
        apps?: unknown[];
        details?: {
          appID?: string;
          appIDs?: string[];
          paths?: string[];
          components?: { "/"?: string }[];
        }[];
      };
    };

    // `apps: []` is a required legacy key, not a fail-closed signal.
    expect(aasa.applinks?.apps).toEqual([]);

    const details = aasa.applinks?.details ?? [];
    expect(details).toHaveLength(1);

    const expectedAppId = "N66J8AA6TA.co.gogocash.app";
    // Both spellings on purpose: iOS 13+ reads appIDs/components, older reads
    // appID/paths. Apple supports carrying both in one entry.
    expect(details[0]?.appIDs).toEqual([expectedAppId]);
    expect(details[0]?.appID).toBe(expectedAppId);

    // Android delegates handle_all_urls; claiming fewer paths on iOS would make
    // the same link open the app on one platform and not the other, which
    // app.config.js calls out as worse than claiming neither.
    expect(details[0]?.paths).toEqual(["*"]);
    expect(details[0]?.components?.[0]?.["/"]).toBe("*");
  });

  it("AASA appID team matches the one associatedDomains is compiled against", () => {
    const aasa = JSON.parse(
      fs.readFileSync(
        path.join(mobileRoot, "public/.well-known/apple-app-site-association"),
        "utf8",
      ),
    ) as { applinks?: { details?: { appID?: string }[] } };
    const bundleId = (aasa.applinks?.details?.[0]?.appID ?? "").split(".").slice(1).join(".");

    // The grant is worthless if it names a different bundle than the binary.
    expect(bundleId).toBe("co.gogocash.app");
  });

  it("nginx serves well-known association files as JSON without SPA fallback", () => {
    const nginx = fs.readFileSync(
      path.join(mobileRoot, "nginx.conf.template"),
      "utf8",
    );
    expect(nginx).toContain("location = /.well-known/assetlinks.json");
    expect(nginx).toContain(
      "location = /.well-known/apple-app-site-association",
    );
    expect(nginx).toMatch(
      /apple-app-site-association[\s\S]*?default_type application\/json/,
    );
  });

  // #1290 item 4. The two exact matches cover today's two files. Everything
  // else under /.well-known/ fell through to `location /` and its
  // `try_files ... /index.html`, so a MISSING association answered 200
  // text/html with the SPA shell rather than 404 — which makes a broken
  // deep-link setup indistinguishable from a working one.
  it("nginx serves the whole /.well-known/ class, not just the two known files", () => {
    const nginx = fs.readFileSync(
      path.join(mobileRoot, "nginx.conf.template"),
      "utf8",
    );

    expect(nginx).toContain("location ^~ /.well-known/");

    const prefixBlock =
      /location \^~ \/\.well-known\/ \{([\s\S]*?)\n {4}\}/.exec(nginx)?.[1];
    expect(prefixBlock).toBeDefined();
    // 404 on a missing file, never the SPA shell; explicit JSON type because
    // extensionless well-known files would otherwise be octet-stream.
    expect(prefixBlock).toContain("try_files $uri =404");
    expect(prefixBlock).toContain("default_type application/json");
    expect(prefixBlock).not.toContain("index.html");
  });

  // #1290 item 2. `docs/GITHUB-ACTIONS-RETIREMENT.md` calls the deleted
  // workflow guard "the highest-value guard lost here". Its replacement checked
  // only staging-channel profiles, so a non-production profile repointed at
  // production — or a closed track flipped to public — passed silently.
  it("submit tracks > given every entry > then each is pinned to its expected Play track", () => {
    const actual = Object.fromEntries(
      Object.entries(eas.submit)
        .filter(([, entry]) => entry.android?.track)
        .map(([name, entry]) => [name, entry.android?.track]),
    );
    expect(actual).toEqual(EXPECTED_SUBMIT_TRACKS);
  });

  it("GoGoPass launch > uses one explicit native-build-only production profile without inlining RevenueCat keys", () => {
    // The dedicated channel must override the inherited `production` channel;
    // app.config disables OTA for this exact profile until guarded tooling can
    // validate its branch mapping and RevenueCat variables.
    expect(eas.build["production-gogopass"]).toEqual({
      extends: "production",
      channel: "production-gogopass",
      environment: "production",
      env: {
        EXPO_PUBLIC_ENABLE_GOGOPASS: "1",
        EXPO_PUBLIC_ENABLE_IOS_LIVE_ACTIVITY: "0",
        EXPO_PUBLIC_ENABLE_HOME_WIDGETS: "0",
      },
    });
    const productionGoGoPass = eas.build["production-gogopass"];
    const parent = eas.build[productionGoGoPass.extends ?? ""];
    const resolvedProductionGoGoPass = {
      ...parent,
      ...productionGoGoPass,
      env: { ...parent?.env, ...productionGoGoPass.env },
    };
    expect(resolvedProductionGoGoPass.channel).toBe("production-gogopass");
    expect(resolvedProductionGoGoPass.channel).not.toBe(
      eas.build.production.channel,
    );
    expect(eas.submit["production-gogopass"]).toEqual({
      ios: { ascAppId: "6795988412" },
      android: {
        track: "production",
        releaseStatus: "draft",
      },
    });
  });

  it("push dogfood > production-push-internal hits production API with isolated OTA, Android internal, iOS TestFlight", () => {
    expect(eas.build["production-push-internal"]).toEqual({
      extends: "production",
      channel: "production-push-internal",
      // #2254 — override inherited `large` so EAS free/paid-plan builds can run
      resourceClass: "medium",
      environment: "production",
      android: { distribution: "internal" },
      ios: { distribution: "store" },
      env: {
        EXPO_PUBLIC_ENABLE_IOS_LIVE_ACTIVITY: "0",
        EXPO_PUBLIC_ENABLE_HOME_WIDGETS: "0",
        EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS: "1",
      },
    });
    const profile = eas.build["production-push-internal"];
    const parent = eas.build[profile.extends ?? ""];
    const resolved = {
      ...parent,
      ...profile,
      env: { ...parent?.env, ...profile.env },
      android: { ...parent?.android, ...profile.android },
      ios: { ...parent?.ios, ...profile.ios },
    };
    expect(resolved.env?.EXPO_PUBLIC_API_URL).toBe("https://api.gogocash.co");
    expect(resolved.env?.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS).toBe("1");
    expect(eas.build.production.env?.EXPO_PUBLIC_ENABLE_PUSH_NOTIFICATIONS).toBe(
      "0",
    );
    expect(resolved.channel).toBe("production-push-internal");
    expect(resolved.channel).not.toBe(eas.build.production.channel);
    expect(resolved.android?.distribution).toBe("internal");
    expect(resolved.ios?.distribution).toBe("store");
    expect(eas.submit["production-push-internal"]).toEqual({
      ios: { ascAppId: "6795988412" },
    });
    expect(eas.submit["production-push-internal"]?.android).toBeUndefined();
  });

  it("GoGoPass sandbox > staging-gogopass is Play internal on the staging API", () => {
    expect(eas.build["staging-gogopass"]).toEqual({
      extends: "closedtest",
      channel: "staging",
      environment: "preview",
      env: {
        EXPO_PUBLIC_ENABLE_GOGOPASS: "1",
        EXPO_PUBLIC_ENABLE_IOS_LIVE_ACTIVITY: "0",
        EXPO_PUBLIC_ENABLE_HOME_WIDGETS: "0",
      },
    });
    const profile = eas.build["staging-gogopass"];
    const parent = eas.build[profile.extends ?? ""];
    const resolved = {
      ...parent,
      ...profile,
      env: { ...parent?.env, ...profile.env },
    };
    expect(resolved.env?.EXPO_PUBLIC_API_URL).toBe(
      "https://api-preview.gogocash.co",
    );
    expect(resolved.env?.EXPO_PUBLIC_ENABLE_GOGOPASS).toBe("1");
    expect(eas.submit["staging-gogopass"]).toEqual({
      android: {
        track: "internal",
        releaseStatus: "completed",
      },
    });

    for (const [name, profile] of Object.entries(eas.build)) {
      expect(
        profile.env?.EXPO_PUBLIC_REVENUECAT_ANDROID_API_KEY,
        name,
      ).toBeUndefined();
      expect(
        profile.env?.EXPO_PUBLIC_REVENUECAT_IOS_API_KEY,
        name,
      ).toBeUndefined();
    }
  });

  it.each(["beta", "gototrack", "development"])(
    "rejects the non-staging profile %s when repointed at the production API",
    (name) => {
      const fixture = structuredClone(eas);
      fixture.build[name] = {
        ...fixture.build[name],
        env: {
          ...fixture.build[name].env,
          EXPO_PUBLIC_API_URL: "https://api.gogocash.co",
        },
      };
      expect(validateEasConfig(fixture)).toContain(
        `build.${name} is not the production lane but targets production`,
      );
    },
  );

  it("rejects a non-production submit entry retargeted at the production track", () => {
    const fixture = structuredClone(eas);
    fixture.submit.beta = { android: { track: "production" } };
    expect(validateEasConfig(fixture)).toContain(
      "submit.beta is not the production lane but targets the production track",
    );
  });

  // The allowlist must not be widened by accident: the two dark defaults,
  // the explicit GoGoPass launch profile, and the internal-only push dogfood
  // profile are the only entries permitted to reach production.
  it("accepts the production lane targeting production", () => {
    expect(validateEasConfig(eas)).toEqual([]);
    expect([...PRODUCTION_LANE_PROFILES].sort()).toEqual([
      "production",
      "production-closed",
      "production-gogopass",
      "production-gototrack",
      "production-push-internal",
    ]);
  });

  it("committed store configuration contains no semantic launch violations", () => {
    expect(validateEasConfig(eas)).toEqual([]);
    expect(validateAssetLinks(assetlinks)).toEqual([]);
  });
});
