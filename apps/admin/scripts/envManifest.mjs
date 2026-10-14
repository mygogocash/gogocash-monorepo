/**
 * Deployed-artifact env manifest for the admin build (#646).
 *
 * WHY THIS EXISTS. `NEXT_PUBLIC_API_URL` is inlined by Next at BUILD time, so a
 * Railway "skipped build" that re-serves an image built in another environment
 * keeps that environment's API host even though the service variables are
 * correct — exactly what let admin-beta.gogocash.co read and write the staging
 * API on 2026-07-24. Service variables are applied at runtime and prove nothing
 * about the bundle, so the only trustworthy source is the artifact itself.
 *
 * The file is written into public/ before `next build`, so Next serves it at
 * /env-manifest.json (the admin Dockerfile copies public/ into the runner
 * image). `scripts/railway-acceptance.sh` fetches it and compares hosts exactly.
 *
 * The schema string is duplicated in apps/app/scripts/webEnvManifest.mjs; the
 * two front-ends are built by different toolchains and share no runtime package,
 * and the acceptance script matches on this literal. Change both together.
 *
 * Nothing secret goes in here: every field is either already inlined into the
 * public JS bundle or a public hostname.
 */
export const ENV_MANIFEST_SCHEMA = "gogocash.env-manifest/1";
export const ENV_MANIFEST_FILENAME = "env-manifest.json";
const LEGACY_PRODUCTION_OUTPUT_HOSTS = new Set([
  "beta.gogocash.co",
  "api-beta.gogocash.co",
  "admin-beta.gogocash.co",
]);

/** Non-empty trimmed string, or null — JSON `null` reads better than `""`. */
function orNull(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return text === "" ? null : text;
}

function hostname(value) {
  try {
    return new URL(value).hostname.toLowerCase();
  } catch {
    return "";
  }
}

export function findAdminEnvProblems(env) {
  const outputUrls = [
    env.NEXT_PUBLIC_API_URL,
    env.NEXT_PUBLIC_APP_URL,
    env.NEXTAUTH_URL,
  ];
  const legacyHosts = outputUrls
    .map(hostname)
    .filter((host) => LEGACY_PRODUCTION_OUTPUT_HOSTS.has(host));

  return legacyHosts.length === 0
    ? []
    : [
        `Legacy beta hosts are inbound compatibility aliases only and cannot be emitted by an admin build: ${[
          ...new Set(legacyHosts),
        ].join(", ")}.`,
      ];
}

export function assertAdminEnv(env) {
  const problems = findAdminEnvProblems(env);
  if (problems.length > 0) {
    throw new Error(problems.join("\n"));
  }
}

/**
 * The build's commit (migration program P1 step 3). DEPLOY_REVISION is the
 * platform-neutral name for it and decides when set. Unset or blank, the
 * original lookup runs unchanged: RAILWAY_GIT_COMMIT_SHA (an empty Docker ARG
 * still stops the chain), then GITHUB_SHA, then GIT_COMMIT_SHA. A
 * DEPLOY_REVISION that disagrees with RAILWAY_GIT_COMMIT_SHA records no
 * commit at all: an operator comparing two environments must never be shown
 * a wrong SHA. Mirrors apps/app/scripts/webEnvManifest.mjs; the two front-ends
 * share no runtime package, so change both together.
 */
function resolveCommit(env) {
  const deployRevision = orNull(env.DEPLOY_REVISION);
  if (deployRevision === null) {
    return orNull(
      env.RAILWAY_GIT_COMMIT_SHA ?? env.GITHUB_SHA ?? env.GIT_COMMIT_SHA,
    );
  }
  const railwayRevision = orNull(env.RAILWAY_GIT_COMMIT_SHA);
  return railwayRevision === null || railwayRevision === deployRevision
    ? deployRevision
    : null;
}

export function buildAdminEnvManifest(env, builtAt = new Date()) {
  const commit = resolveCommit(env);

  return {
    schema: ENV_MANIFEST_SCHEMA,
    app: "admin",
    apiUrl: orNull(env.NEXT_PUBLIC_API_URL),
    // The customer front-end this admin build deep-links to. Recorded because a
    // mismatch between it and apiUrl is the same cross-env drift in another guise.
    appUrl: orNull(env.NEXT_PUBLIC_APP_URL),
    // Lets an operator confirm the two environments really did build the same
    // source SHA (#646 acceptance criterion 1) instead of inferring it.
    commit: commit === null ? null : commit.slice(0, 12),
    // A deployment whose manifest predates the promote is a reused image.
    builtAt: builtAt.toISOString(),
  };
}

export function serializeEnvManifest(manifest) {
  return `${JSON.stringify(manifest, null, 2)}\n`;
}
