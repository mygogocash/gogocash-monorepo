/**
 * Deployed-artifact env manifest for the Expo web export (#646).
 *
 * WHY THIS EXISTS. `EXPO_PUBLIC_*` are inlined by Expo at EXPORT time, so a
 * Railway "skipped build" that re-serves an image built in another environment
 * keeps that environment's API host even though the service variables are
 * correct. The only reliable way to detect it from outside is to ask the
 * DEPLOYED artifact which API it was built against.
 *
 * Grepping the JS bundle cannot answer that question. Verified against the live
 * bundles on 2026-07-25: the production bundle contains `api-staging` once (the
 * `envDefaults` fallback constant) and the staging bundle contains `api-beta`
 * once (the `PRODUCTION_HOSTS` list in src/config/env.ts). Both literals are
 * inert, both are indistinguishable from a real misconfiguration by substring
 * search, and their presence is why `scripts/railway-acceptance.sh` had to adopt
 * "expected host wins" precedence — which in turn makes a production-built
 * bundle served from app-staging.gogocash.co read as PASS.
 *
 * This manifest is written next to the export (public/ is copied verbatim into
 * the export output, same mechanism as the generated sitemap.xml) and states the
 * build's own inputs. `scripts/railway-acceptance.sh` reads it and compares
 * hosts exactly — no heuristics, no multi-megabyte downloads.
 *
 * The schema string is duplicated in apps/admin/scripts/envManifest.mjs; the two
 * front-ends are built by different toolchains and share no runtime package, and
 * the acceptance script matches on this literal. Change both together.
 */
export const ENV_MANIFEST_SCHEMA = "gogocash.env-manifest/1";
export const ENV_MANIFEST_FILENAME = "env-manifest.json";

/** Non-empty trimmed string, or null — JSON `null` reads better than `""`. */
function orNull(value) {
  const text = typeof value === "string" ? value.trim() : "";
  return text === "" ? null : text;
}

/**
 * The build's commit (migration program P1 step 3). DEPLOY_REVISION is the
 * platform-neutral name for it and decides when set. Unset or blank, the
 * original lookup runs unchanged: RAILWAY_GIT_COMMIT_SHA (an empty Docker ARG
 * still stops the chain), then GITHUB_SHA, then GIT_COMMIT_SHA. A
 * DEPLOY_REVISION that disagrees with RAILWAY_GIT_COMMIT_SHA records no
 * commit at all: an operator comparing two environments must never be shown
 * a wrong SHA. Mirrors apps/api/src/common/platform-identity.ts.
 */
function resolveCommit(env) {
  const deployRevision = orNull(env.DEPLOY_REVISION);
  if (deployRevision === null) {
    return orNull(env.RAILWAY_GIT_COMMIT_SHA ?? env.GITHUB_SHA ?? env.GIT_COMMIT_SHA);
  }
  const railwayRevision = orNull(env.RAILWAY_GIT_COMMIT_SHA);
  return railwayRevision === null || railwayRevision === deployRevision ? deployRevision : null;
}

/**
 * The manifest for a web export produced with `env`.
 *
 * Values come straight from the environment rather than from `envDefaults`: a
 * hosted build must state its own URLs (scripts/webExportEnvGuard.mjs enforces
 * that and runs first), and a local export honestly reporting `null` is better
 * than one that claims the staging fallback it silently inherited.
 */
export function buildWebEnvManifest(env, builtAt = new Date()) {
  const commit = resolveCommit(env);

  return {
    schema: ENV_MANIFEST_SCHEMA,
    app: "app-web",
    apiUrl: orNull(env.EXPO_PUBLIC_API_URL),
    frontendUrl: orNull(env.EXPO_PUBLIC_FRONTEND_URL),
    appEnv: orNull(env.EXPO_PUBLIC_APP_ENV),
    accountDataSource: orNull(env.EXPO_PUBLIC_ACCOUNT_DATA_SOURCE),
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
