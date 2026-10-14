import { resolveDeployEnvironment } from '../common/platform-identity';

/**
 * Whether this process runs a production deployment, for RevenueCat's
 * sandbox refusal and the GoGoPass benefit environment.
 *
 * The deployment environment comes from common/platform-identity.ts:
 * DEPLOY_ENV, else Railway's RAILWAY_ENVIRONMENT_NAME. NODE_ENV decides only
 * when neither is set. A DEPLOY_ENV that disagrees with Railway's name reads
 * as production, the strict answer, because sandbox purchases must never be
 * honoured where production is a possibility.
 */
export function isProductionDeployment(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const deployment = resolveDeployEnvironment(env);
  if (deployment.source === 'conflict') return true;
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const deploymentEnvironment = deployment.value?.trim().toLowerCase();

  if (deploymentEnvironment) {
    return (
      deploymentEnvironment === 'production' || deploymentEnvironment === 'prod'
    );
  }
  return nodeEnv === 'production';
}
