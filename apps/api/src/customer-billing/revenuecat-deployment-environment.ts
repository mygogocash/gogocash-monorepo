/**
 * Lowercased platform environment names that are explicitly non-production.
 * Any other non-empty platform environment name (such as `production`, `prod`,
 * `production-v2`, or `canary`) fails closed as production.
 */
export const KNOWN_NON_PRODUCTION_ENVIRONMENTS: ReadonlySet<string> = new Set([
  'preview',
  'staging',
  'dev',
  'development',
  'local',
  'test',
]);

/**
 * Return the platform-attested deployment environment name (lowercased).
 *
 * Precedence:
 * 1. Railway (`RAILWAY_ENVIRONMENT_NAME`).
 * 2. Cloudflare Containers (`CLOUDFLARE_DEPLOYMENT_ENVIRONMENT`), accepted
 *    only when Cloudflare's Firecracker runtime has injected
 *    `CLOUDFLARE_APPLICATION_ID` into the container process so copied env
 *    files outside Cloudflare Containers cannot downgrade production gates.
 */
export function readTrustedDeploymentEnvironment(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const railwayEnvironment = env.RAILWAY_ENVIRONMENT_NAME?.trim().toLowerCase();
  if (railwayEnvironment) {
    return railwayEnvironment;
  }
  if (env.CLOUDFLARE_APPLICATION_ID?.trim()) {
    const cloudflareEnvironment =
      env.CLOUDFLARE_DEPLOYMENT_ENVIRONMENT?.trim().toLowerCase();
    if (cloudflareEnvironment) {
      return cloudflareEnvironment;
    }
  }
  return undefined;
}

/**
 * Return the platform-attested deployment revision (trimmed) when available:
 * Railway's `RAILWAY_GIT_COMMIT_SHA`, or Cloudflare Containers'
 * `CLOUDFLARE_GIT_COMMIT_SHA` when `CLOUDFLARE_APPLICATION_ID` is present.
 */
export function readTrustedDeploymentRevision(
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const railwayRevision = env.RAILWAY_GIT_COMMIT_SHA?.trim();
  if (railwayRevision) {
    return railwayRevision;
  }
  if (env.CLOUDFLARE_APPLICATION_ID?.trim()) {
    const cloudflareRevision = env.CLOUDFLARE_GIT_COMMIT_SHA?.trim();
    if (cloudflareRevision) {
      return cloudflareRevision;
    }
  }
  return undefined;
}

export function isProductionDeployment(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const deploymentEnvironment = readTrustedDeploymentEnvironment(env);

  if (deploymentEnvironment) {
    return !KNOWN_NON_PRODUCTION_ENVIRONMENTS.has(deploymentEnvironment);
  }
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  return nodeEnv === 'production';
}
