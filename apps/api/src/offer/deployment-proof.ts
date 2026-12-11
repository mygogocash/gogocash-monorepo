import { ServiceUnavailableException } from '@nestjs/common';

export const DEPLOYMENT_REVISION_SCHEMA =
  'gogocash.deployment-revision.v1' as const;
export const DEPLOYMENT_REVISION_HEADER =
  'X-GoGoCash-Deployment-Revision' as const;

const ALLOWED_ENVIRONMENTS = new Set(['dev', 'staging', 'preview']);
const FULL_GIT_REVISION = /^[0-9a-f]{40}$/;

function readDeploymentProof(environment: NodeJS.ProcessEnv = process.env) {
  // This endpoint is a platform deployment attestation, not a generic build
  // metadata echo. Accept only Railway's runtime-injected pair, or the
  // Cloudflare Containers deployment pair when Cloudflare's Firecracker
  // runtime has injected CLOUDFLARE_APPLICATION_ID, so a copied
  // COMMIT_SHA/APP_ENV cannot fabricate deploy proof in another runtime.
  const railwayEnvironment = environment.RAILWAY_ENVIRONMENT_NAME?.trim();
  if (railwayEnvironment) {
    const railwayRevision =
      environment.RAILWAY_GIT_COMMIT_SHA?.trim().toLowerCase();
    if (
      !ALLOWED_ENVIRONMENTS.has(railwayEnvironment) ||
      !railwayRevision ||
      !FULL_GIT_REVISION.test(railwayRevision)
    ) {
      return null;
    }
    return {
      schema: DEPLOYMENT_REVISION_SCHEMA,
      environment: railwayEnvironment,
      revision: railwayRevision,
    };
  }

  if (!environment.CLOUDFLARE_APPLICATION_ID?.trim()) {
    return null;
  }

  const cloudflareEnvironment =
    environment.CLOUDFLARE_DEPLOYMENT_ENVIRONMENT?.trim();
  const cloudflareRevision =
    environment.CLOUDFLARE_GIT_COMMIT_SHA?.trim().toLowerCase();
  if (
    !cloudflareEnvironment ||
    !ALLOWED_ENVIRONMENTS.has(cloudflareEnvironment) ||
    !cloudflareRevision ||
    !FULL_GIT_REVISION.test(cloudflareRevision)
  ) {
    return null;
  }
  return {
    schema: DEPLOYMENT_REVISION_SCHEMA,
    environment: cloudflareEnvironment,
    revision: cloudflareRevision,
  };
}

export function getDeploymentProofIfAvailable(
  environment: NodeJS.ProcessEnv = process.env,
) {
  return readDeploymentProof(environment);
}

export function resolveDeploymentProof(
  environment: NodeJS.ProcessEnv = process.env,
) {
  const proof = readDeploymentProof(environment);
  if (!proof) {
    throw new ServiceUnavailableException('Deployment proof is unavailable');
  }
  return proof;
}
