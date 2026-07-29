import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");

const placeholderPattern =
  /(?:REPLACE_WITH|SET_VIA|CHANGE_ME|YOUR_[A-Z0-9_]+_HERE)/i;
const sha256FingerprintPattern = /^[0-9A-F]{2}(?::[0-9A-F]{2}){31}$/i;

type EasProfile = {
  channel?: string;
  env?: Record<string, string>;
  extends?: string;
};

type EasConfig = {
  build: Record<string, EasProfile>;
  submit: Record<
    string,
    {
      android?: { track?: string };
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
    if (profile.channel !== "staging") continue;
    const env = profile.env ?? {};
    if (
      canonicalHostname(env.EXPO_PUBLIC_API_URL) === "api.gogocash.co" ||
      canonicalHostname(env.EXPO_PUBLIC_FRONTEND_URL) === "app.gogocash.co"
    ) {
      errors.push(`build.${name} staging channel targets production`);
    }
    if (eas.submit[name]?.android?.track === "production") {
      errors.push(`submit.${name} staging channel targets production`);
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
        "build.preview staging channel targets production",
        "submit.preview staging channel targets production",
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
      "build.preview staging channel targets production",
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

  it("committed store configuration contains no semantic launch violations", () => {
    expect(validateEasConfig(eas)).toEqual([]);
    expect(validateAssetLinks(assetlinks)).toEqual([]);
  });
});
