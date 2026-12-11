/**
 * PostHog OTLP logs bootstrap for the Nest API.
 *
 * Kill-switched via POSTHOG_LOGS_ENABLED=true. Dual-writes Nest Logger
 * output when {@link PostHogNestLogger} is registered in main.ts.
 */

import {
  logs,
  SeverityNumber,
  type Logger as OtelLogger,
} from '@opentelemetry/api-logs';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-http';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchLogRecordProcessor,
  LoggerProvider,
} from '@opentelemetry/sdk-logs';
import { readTrustedDeploymentRevision } from '../customer-billing/revenuecat-deployment-environment';
import {
  ATTR_SERVICE_NAME,
  ATTR_SERVICE_VERSION,
} from '@opentelemetry/semantic-conventions';
import {
  resolveLoggingConfig,
  scrubLogAttributeKey,
  shouldExportNestLogLevel,
  type NestLogLevel,
  type LoggingConfig,
} from './logging.config';

type StartedLogging = {
  provider: LoggerProvider;
  otelLogger: OtelLogger;
  includeDebug: boolean;
  shutdown: () => Promise<void>;
};

let started: StartedLogging | null = null;

const NEST_LEVEL_TO_SEVERITY: Record<
  NestLogLevel,
  { text: string; number: SeverityNumber }
> = {
  verbose: { text: 'trace', number: SeverityNumber.TRACE },
  debug: { text: 'debug', number: SeverityNumber.DEBUG },
  log: { text: 'info', number: SeverityNumber.INFO },
  warn: { text: 'warn', number: SeverityNumber.WARN },
  error: { text: 'error', number: SeverityNumber.ERROR },
};

function buildLogProcessor(
  config: Extract<LoggingConfig, { enabled: true }>,
): BatchLogRecordProcessor {
  const exporter = new OTLPLogExporter({
    url: config.logsEndpoint,
    headers: {
      Authorization: config.authorizationHeader,
    },
  });
  return new BatchLogRecordProcessor({ exporter });
}

/**
 * Start PostHog OTLP log export when enabled. Idempotent.
 */
export function startPostHogLogging(
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  if (started) {
    return true;
  }

  const config = resolveLoggingConfig(env);
  if (!config.enabled) {
    return false;
  }

  const provider = new LoggerProvider({
    resource: resourceFromAttributes({
      [ATTR_SERVICE_NAME]: config.serviceName,
      [ATTR_SERVICE_VERSION]:
        readTrustedDeploymentRevision(env) ||
        env.npm_package_version ||
        '0.0.0',
      'deployment.environment': config.environment,
    }),
    processors: [buildLogProcessor(config)],
  });

  logs.setGlobalLoggerProvider(provider);

  const otelLogger = logs.getLogger(config.serviceName);

  started = {
    provider,
    otelLogger,
    includeDebug: config.includeDebug,
    shutdown: async () => {
      await provider.shutdown();
    },
  };

  return true;
}

export async function shutdownPostHogLogging(): Promise<void> {
  if (!started) {
    return;
  }
  const current = started;
  started = null;
  await current.shutdown();
}

/** Test-only: reset module state between specs. */
export function _resetPostHogLoggingForTests(): void {
  started = null;
}

export function isPostHogLoggingEnabled(): boolean {
  return started !== null;
}

export type EmitPostHogLogInput = {
  level: NestLogLevel;
  message: string;
  context?: string;
  attributes?: Record<string, string | number | boolean>;
};

/**
 * Emit a structured log to PostHog when export is enabled.
 * No-ops when the kill switch is off.
 */
export function emitPostHogLog(input: EmitPostHogLogInput): void {
  if (!started) {
    return;
  }
  if (!shouldExportNestLogLevel(input.level, started.includeDebug)) {
    return;
  }

  const severity = NEST_LEVEL_TO_SEVERITY[input.level];
  const attributes: Record<string, string | number | boolean> = {};
  if (input.context) {
    attributes['nest.context'] = input.context;
  }
  for (const [key, value] of Object.entries(input.attributes ?? {})) {
    if (!scrubLogAttributeKey(key)) {
      continue;
    }
    attributes[key] = value;
  }

  started.otelLogger.emit({
    severityText: severity.text,
    severityNumber: severity.number,
    body: input.message,
    attributes,
  });
}
