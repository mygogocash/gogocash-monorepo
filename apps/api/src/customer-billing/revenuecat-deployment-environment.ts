export function isProductionDeployment(
  env: Record<string, string | undefined> = process.env,
): boolean {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  const railwayEnvironment = env.RAILWAY_ENVIRONMENT_NAME?.trim().toLowerCase();

  if (railwayEnvironment) {
    return railwayEnvironment === 'production' || railwayEnvironment === 'prod';
  }
  return nodeEnv === 'production';
}
