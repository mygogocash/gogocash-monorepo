/**
 * PostHog distributed tracing (OTLP) — configuration only.
 *
 * Fail-closed: only the literal string `true` for POSTHOG_TRACING_ENABLED
 * enables export. Uses the project token (phc_*), never a personal API key.
 */

import { readTrustedDeploymentEnvironment } from '../customer-billing/revenuecat-deployment-environment';

export type TracingConfig =
  | { enabled: false }
  | {
      enabled: true;
      serviceName: string;
      environment: string;
      sampleRate: number;
      tracesEndpoint: string;
      authorizationHeader: string;
    };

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

export function resolvePostHogTracesEndpoint(host: string): string {
  const trimmed = host.trim().replace(/\/+$/, '');
  return `${trimmed}/i/v1/traces`;
}

function resolveSampleRate(raw: string | undefined): number | null {
  if (raw === undefined || raw.trim() === '') {
    return 0.1;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  if (parsed > 1) {
    return 1;
  }
  return parsed;
}

export function resolveTracingConfig(
  env: NodeJS.ProcessEnv = process.env,
): TracingConfig {
  if (env.POSTHOG_TRACING_ENABLED !== 'true') {
    return { enabled: false };
  }

  const apiKey = env.POSTHOG_KEY?.trim();
  if (!apiKey) {
    return { enabled: false };
  }

  const sampleRate = resolveSampleRate(env.POSTHOG_TRACING_SAMPLE_RATE);
  if (sampleRate === null) {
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
    sampleRate,
    tracesEndpoint: resolvePostHogTracesEndpoint(host),
    authorizationHeader: `Bearer ${apiKey}`,
  };
}

/** Drop attributes that can carry credentials or subject identifiers. */
export function scrubSpanAttributeKey(key: string): boolean {
  const lower = key.toLowerCase();
  return !SENSITIVE_ATTRIBUTE_SUBSTRINGS.some((part) => lower.includes(part));
}
