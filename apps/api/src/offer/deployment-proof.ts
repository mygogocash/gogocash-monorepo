import { ServiceUnavailableException } from '@nestjs/common';

export const DEPLOYMENT_REVISION_SCHEMA =
  'gogocash.deployment-revision.v1' as const;
export const DEPLOYMENT_REVISION_HEADER =
  'X-GoGoCash-Deployment-Revision' as const;

const ALLOWED_ENVIRONMENTS = new Set(['dev', 'staging', 'preview']);
const FULL_GIT_REVISION = /^[0-9a-f]{40}$/;

function readDeploymentProof(environment: NodeJS.ProcessEnv = process.env) {
  // This endpoint is a Railway deployment attestation, not a generic build
  // metadata echo. Accept only Railway's runtime-injected pair so a copied
  // COMMIT_SHA/APP_ENV cannot fabricate deploy proof in another runtime.
  const deploymentEnvironment = environment.RAILWAY_ENVIRONMENT_NAME?.trim();
  const revision = environment.RAILWAY_GIT_COMMIT_SHA?.trim().toLowerCase();
  if (
    !deploymentEnvironment ||
    !ALLOWED_ENVIRONMENTS.has(deploymentEnvironment) ||
    !revision ||
    !FULL_GIT_REVISION.test(revision)
  ) {
    return null;
  }
  return {
    schema: DEPLOYMENT_REVISION_SCHEMA,
    environment: deploymentEnvironment,
    revision,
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
