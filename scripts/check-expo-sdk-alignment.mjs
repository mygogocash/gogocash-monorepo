#!/usr/bin/env node
/**
 * Release EAS builds refuse to start while the app is not yet on the Expo SDK
 * matrix, or a proof is still open, before the first release binary of the
 * current runtime (#5161).
 *
 * runtimeVersion follows appVersion. A release binary built before the
 * alignment would carry older native code than a later binary of the same
 * runtime, and OTAs built from the aligned JS would reach both.
 *
 * A release build is a store build, or any build on the production EAS
 * environment. Both are resolved from apps/app/eas.json for EAS_BUILD_PLATFORM,
 * with `extends` and the android/ios blocks merged the way @expo/eas-json merges
 * them. Without a platform, the profile is gated when either platform's build
 * is a release build. A profile missing from eas.json fails closed. Internal
 * builds off the production environment (the development, preview and
 * gototrack profiles today) are not gated: the proofs need them.
 *
 * EAS runs lifecycle hooks only from the app's own package.json, so
 * apps/app/package.json runs this file twice:
 * - eas-build-pre-install, before npm ci: refuses while
 *   apps/app/expo-sdk-alignment.json lists a pending package or an open proof.
 *   The app suite (apps/app/src/__tests__/expo-sdk-alignment.test.ts) keeps
 *   that file equal to the lockfile.
 * - eas-build-post-install (--installed), after npm ci: recomputes from the
 *   installed tree which packages are off the matrix, and refuses when any is
 *   outside REVIEWED_HELD. A developer-machine build archives the working tree,
 *   so a local edit of the alignment file cannot pass this step.
 *
 * It imports only Node built-ins. Every branch prints one line, and a refusal
 * exits non-zero, which is what fails an EAS build.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const scriptFile = fileURLToPath(import.meta.url);
const repoRoot = path.resolve(path.dirname(scriptFile), "..");
const appDir = path.join(repoRoot, "apps/app");
export const EXPO_SDK_ALIGNMENT_FILE = path.join(appDir, "expo-sdk-alignment.json");
export const EAS_CONFIG_FILE = path.join(appDir, "eas.json");

/**
 * Packages kept below the matrix on purpose. The app suite pins the same set in
 * expo-sdk-alignment.json, so widening it takes a reviewed change in both.
 */
export const REVIEWED_HELD = Object.freeze([
  "react-native-reanimated",
  "react-native-safe-area-context",
  "react-native-svg",
]);

const PLATFORMS = ["android", "ios"];
const PROFILE_FIELDS = ["distribution", "environment"];
const BLOCKING_KEYS = [
  "pendingBeforeProductionBuild",
  "proofsBeforeProductionBuild",
];
const REFUSAL_REASON =
  "A release binary built before the alignment would share its runtimeVersion with later binaries whose native code differs.";

const pickProfileFields = (source) =>
  Object.fromEntries(
    PROFILE_FIELDS.filter((key) => source?.[key] !== undefined).map((key) => [
      key,
      source[key],
    ]),
  );

/**
 * distribution and environment of one profile for one platform: the `extends`
 * chain merged child over parent, common fields and platform blocks alike,
 * then the platform block laid over the common fields.
 */
export function resolveBuildProfile(easConfig, name, platform) {
  const chain = [];
  const seen = new Set();
  for (let current = name; current !== undefined; ) {
    if (seen.has(current)) {
      throw new Error(
        `[expo-sdk-alignment] eas.json build profile ${JSON.stringify(current)} extends itself`,
      );
    }
    seen.add(current);
    const profile = easConfig?.build?.[current];
    if (profile === null || typeof profile !== "object") {
      throw new Error(
        `[expo-sdk-alignment] eas.json has no build profile ${JSON.stringify(current)}`,
      );
    }
    chain.unshift(profile);
    current = profile.extends;
  }
  let common = {};
  let platformBlock = {};
  for (const profile of chain) {
    common = { ...common, ...pickProfileFields(profile) };
    platformBlock = { ...platformBlock, ...pickProfileFields(profile[platform]) };
  }
  const merged = { ...common, ...platformBlock };
  return {
    distribution: merged.distribution ?? "store",
    environment: merged.environment ?? null,
  };
}

/** Store binaries, and any build on the production environment, are gated. */
export function isReleaseBuild({ distribution, environment }) {
  return distribution === "store" || environment === "production";
}

/** The three range shapes the matrix uses: exact, ~x.y.z and ^x.y.z. */
export function satisfiesMatrixRange(version, range) {
  const rangeMatch = /^([~^]?)(\d+)\.(\d+)\.(\d+)$/.exec(range);
  if (!rangeMatch) {
    throw new Error(
      `unsupported matrix range ${JSON.stringify(range)}: widen satisfiesMatrixRange deliberately`,
    );
  }
  const versionMatch = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!versionMatch) return false;
  const [, operator, ...bound] = rangeMatch;
  const [major, minor, patch] = versionMatch.slice(1).map(Number);
  const [boundMajor, boundMinor, boundPatch] = bound.map(Number);
  const order = major - boundMajor || minor - boundMinor || patch - boundPatch;
  if (operator === "") return order === 0;
  if (order < 0) return false;
  if (operator === "~") return major === boundMajor && minor === boundMinor;
  if (boundMajor > 0) return major === boundMajor;
  return boundMinor > 0
    ? major === 0 && minor === boundMinor
    : major === 0 && minor === 0 && patch === boundPatch;
}

/**
 * The profile the gate applies to, or null outside EAS. Returns
 * { profile, gated, summary }, where summary describes the resolved builds.
 */
function resolveGate(env, readFile) {
  const profile = String(env.EAS_BUILD_PROFILE ?? "").trim();
  if (profile === "") {
    if (["true", "1"].includes(String(env.EAS_BUILD ?? "").trim())) {
      throw new Error(
        "[expo-sdk-alignment] EAS_BUILD is set but EAS_BUILD_PROFILE is empty: refusing to guess the profile (#5161)",
      );
    }
    console.log(
      "[expo-sdk-alignment] not an EAS build (no EAS_BUILD_PROFILE): nothing to gate",
    );
    return null;
  }
  const easConfig = JSON.parse(readFile(EAS_CONFIG_FILE));
  const requested = String(env.EAS_BUILD_PLATFORM ?? "").trim().toLowerCase();
  const platforms = PLATFORMS.includes(requested) ? [requested] : PLATFORMS;
  const builds = platforms.map((platform) => ({
    platform,
    ...resolveBuildProfile(easConfig, profile, platform),
  }));
  const summary = builds
    .map(
      ({ platform, distribution, environment }) =>
        `${platform}: ${distribution} distribution, ${environment ? `${environment} environment` : "no environment in eas.json"}`,
    )
    .join("; ");
  return { profile, gated: builds.some(isReleaseBuild), summary };
}

export function assertExpoSdkAlignedForProductionBuild({
  env = process.env,
  readFile = (filePath) => fs.readFileSync(filePath, "utf8"),
} = {}) {
  const gate = resolveGate(env, readFile);
  if (gate === null) return { checked: false, profile: null };
  const { profile, gated, summary } = gate;
  if (!gated) {
    console.log(`[expo-sdk-alignment] ${profile}: not gated (${summary})`);
    return { checked: false, profile };
  }

  const alignment = JSON.parse(readFile(EXPO_SDK_ALIGNMENT_FILE));
  for (const key of BLOCKING_KEYS) {
    const value = alignment?.[key];
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(
        `[expo-sdk-alignment] ${EXPO_SDK_ALIGNMENT_FILE} must have an object ${key}`,
      );
    }
  }

  const pending = Object.keys(alignment.pendingBeforeProductionBuild);
  const proofs = Object.keys(alignment.proofsBeforeProductionBuild);
  if (pending.length > 0 || proofs.length > 0) {
    const lines = [
      `[expo-sdk-alignment] ${profile}: refusing a release build (#5161).`,
    ];
    if (pending.length > 0) {
      lines.push(
        `Align these to the Expo SDK ${alignment.expoSdk} matrix first: ${pending.join(", ")}.`,
      );
    }
    if (proofs.length > 0) {
      lines.push(`Run these proofs first: ${proofs.join(", ")}.`);
    }
    lines.push(
      `Then delete them from apps/app/expo-sdk-alignment.json. ${REFUSAL_REASON}`,
    );
    throw new Error(lines.join("\n"));
  }

  console.log(
    `[expo-sdk-alignment] ${profile}: on the Expo SDK ${alignment.expoSdk} matrix, no open proofs`,
  );
  return { checked: true, profile };
}

/** The version Node loads from apps/app: its own copy first, then the hoisted one. */
function installedVersion(name) {
  for (const base of [appDir, repoRoot]) {
    const manifest = path.join(base, "node_modules", name, "package.json");
    if (fs.existsSync(manifest)) {
      return JSON.parse(fs.readFileSync(manifest, "utf8")).version;
    }
  }
  return null;
}

export function assertInstalledTreeAlignedForProductionBuild({
  env = process.env,
  readFile = (filePath) => fs.readFileSync(filePath, "utf8"),
} = {}) {
  const gate = resolveGate(env, readFile);
  if (gate === null) return { checked: false, profile: null };
  const { profile, gated, summary } = gate;
  if (!gated) {
    console.log(`[expo-sdk-alignment] ${profile}: not gated (${summary})`);
    return { checked: false, profile };
  }

  const expoVersion = installedVersion("expo");
  const expoDir = [appDir, repoRoot]
    .map((base) => path.join(base, "node_modules", "expo"))
    .find((dir) => fs.existsSync(path.join(dir, "package.json")));
  if (!expoVersion || !expoDir) {
    throw new Error(
      `[expo-sdk-alignment] ${profile}: expo is not installed, so the installed tree cannot be checked (#5161)`,
    );
  }
  const matrix = JSON.parse(
    readFile(path.join(expoDir, "bundledNativeModules.json")),
  );
  const offMatrix = Object.entries(matrix)
    .filter(([name, range]) => {
      const version = installedVersion(name);
      return version !== null && !satisfiesMatrixRange(version, range);
    })
    .map(([name]) => name)
    .sort();
  const unreviewed = offMatrix.filter((name) => !REVIEWED_HELD.includes(name));
  if (unreviewed.length > 0) {
    throw new Error(
      [
        `[expo-sdk-alignment] ${profile}: refusing a release build (#5161).`,
        `These are installed outside the Expo SDK ${expoVersion} matrix: ${unreviewed.join(", ")}.`,
        `Align them first. ${REFUSAL_REASON}`,
      ].join("\n"),
    );
  }
  console.log(
    `[expo-sdk-alignment] ${profile}: installed tree is on the Expo SDK ${expoVersion} matrix (held: ${offMatrix.join(", ") || "none"})`,
  );
  return { checked: true, profile };
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(scriptFile);
  } catch {
    return false;
  }
}

if (isMainModule()) {
  try {
    const args = process.argv.slice(2);
    const unknown = args.find((arg) => arg !== "--installed");
    if (unknown !== undefined) {
      throw new Error(
        `[expo-sdk-alignment] unknown argument ${JSON.stringify(unknown)}`,
      );
    }
    if (args.includes("--installed")) {
      assertInstalledTreeAlignedForProductionBuild();
    } else {
      assertExpoSdkAlignedForProductionBuild();
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
