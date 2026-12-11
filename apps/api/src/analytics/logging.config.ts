/**
 * PostHog Logs (OTLP) — configuration only.
 *
 * Fail-closed: only the literal string `true` for POSTHOG_LOGS_ENABLED
 * enables export. Uses the project token (phc_*), never a personal API key.
 */

export type LoggingConfig =
  | { enabled: false }
  | {
      enabled: true;
      serviceName: string;
      environment: string;
      includeDebug: boolean;
      logsEndpoint: string;
      authorizationHeader: string;
    };

import { readTrustedDeploymentEnvironment } from '../customer-billing/revenuecat-deployment-environment';

export type NestLogLevel = 'log' | 'error' | 'warn' | 'debug' | 'verbose';

const SENSITIVE_ATTRIBUTE_SUBSTRINGS = [
  'authorization',
  'cookie',
  'set-cookie',
  'x-api-key',
  'x-auth',
  'password',
  'secret',
  'token',
  'email',
  'phone',
  'raw_body',
  'request.body',
] as const;

export function resolvePostHogLogsEndpoint(host: string): string {
  const trimmed = host.trim().replace(/\/+$/, '');
  return `${trimmed}/i/v1/logs`;
}

export function resolveLoggingConfig(
  env: NodeJS.ProcessEnv = process.env,
): LoggingConfig {
  if (env.POSTHOG_LOGS_ENABLED !== 'true') {
    return { enabled: false };
  }

  const apiKey = env.POSTHOG_KEY?.trim();
  if (!apiKey) {
    return { enabled: false };
  }

  const host = env.POSTHOG_HOST?.trim() || 'https://us.i.posthog.com';

  return {
    enabled: true,
    serviceName: env.OTEL_SERVICE_NAME?.trim() || 'gogocash-api',
    environment:
      readTrustedDeploymentEnvironment(env) ||
      env.NODE_ENV?.trim() ||
      'unknown',
    includeDebug: env.POSTHOG_LOGS_INCLUDE_DEBUG === 'true',
    logsEndpoint: resolvePostHogLogsEndpoint(host),
    authorizationHeader: `Bearer ${apiKey}`,
  };
}

/** Nest `log` maps to OTEL info; debug/verbose stay off unless explicitly opened. */
export function shouldExportNestLogLevel(
  level: NestLogLevel,
  includeDebug: boolean,
): boolean {
  if (level === 'debug' || level === 'verbose') {
    return includeDebug;
  }
  return level === 'log' || level === 'warn' || level === 'error';
}

/** Drop attributes that can carry credentials or subject identifiers. */
export function scrubLogAttributeKey(key: string): boolean {
  const lower = key.toLowerCase();
  return !SENSITIVE_ATTRIBUTE_SUBSTRINGS.some((part) => lower.includes(part));
}
