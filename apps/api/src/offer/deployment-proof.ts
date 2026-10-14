import { ServiceUnavailableException } from '@nestjs/common';

import {
  resolveDeployEnvironment,
  resolveDeployRevision,
} from '../common/platform-identity';

export const DEPLOYMENT_REVISION_SCHEMA =
  'gogocash.deployment-revision.v1' as const;
export const DEPLOYMENT_REVISION_HEADER =
  'X-GoGoCash-Deployment-Revision' as const;

const ALLOWED_ENVIRONMENTS = new Set(['dev', 'staging', 'preview']);
const FULL_GIT_REVISION = /^[0-9a-f]{40}$/;

function readDeploymentProof(environment: NodeJS.ProcessEnv = process.env) {
  // This endpoint is a deployment attestation, not a generic build metadata
  // echo. Accept only the platform's own pair: Railway's runtime-injected
  // names, or DEPLOY_ENV and DEPLOY_REVISION on a host that is not Railway
  // (common/platform-identity.ts). A copied COMMIT_SHA/APP_ENV never counts,
  // and a pair that disagrees with Railway's resolves to nothing.
  const deploymentEnvironment =
    resolveDeployEnvironment(environment).value?.trim();
  const revision = resolveDeployRevision(environment)
    .value?.trim()
    .toLowerCase();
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
