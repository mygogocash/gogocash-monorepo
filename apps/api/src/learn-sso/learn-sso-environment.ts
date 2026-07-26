export type HostedLearnEnvironment = 'preview' | 'production';

export function resolveHostedLearnEnvironment(
  env: NodeJS.ProcessEnv = process.env,
): HostedLearnEnvironment | null {
  const normalize = (
    raw: string | undefined,
  ): HostedLearnEnvironment | null => {
    const value = raw?.trim().toLowerCase();
    if (value === 'preview' || value === 'staging') return 'preview';
    if (value === 'production') return 'production';
    return null;
  };
  const railwayValues = [
    env.RAILWAY_ENVIRONMENT_NAME,
    env.RAILWAY_ENVIRONMENT,
  ].filter((value): value is string => Boolean(value?.trim()));
  const values = [
    ...railwayValues.map(normalize),
    normalize(env.APP_ENV),
    normalize(env.GOGOCASH_ENV),
  ].filter((value): value is HostedLearnEnvironment => Boolean(value));
  const distinct = new Set(values);

  if (railwayValues.length > 0 && values.length === 0) {
    throw new Error(
      'Learn SSO cannot identify this hosted Railway environment.',
    );
  }
  if (distinct.size > 1) {
    throw new Error('Learn SSO environment identity is conflicting.');
  }
  return values[0] ?? null;
}
