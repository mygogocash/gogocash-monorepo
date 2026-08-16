import { Logger } from '@nestjs/common';
import { describeSchedulerOwnership } from './scheduler-ownership';
import { assertProductionClosedWithdrawalContainment } from '../withdraw/withdraw-gate';
import { resolveNestLoggerForPostHog } from '../analytics/logging.nest-logger';

/**
 * Shared safety prologue for BOTH entry points: src/main.ts (HTTP) and
 * src/worker.ts (application context, owns the money crons once split).
 *
 * Every boot-time invariant must live here, not in one entry file — a guard
 * added only to main.ts would protect the HTTP service while the worker runs
 * the very jobs the guard exists for. Returns the NestFactory options carrying
 * the PostHog dual-write logger when POSTHOG_LOGS_ENABLED.
 */
export function runBootstrapPreflight(): {
  logger?: NonNullable<ReturnType<typeof resolveNestLoggerForPostHog>>;
} {
  assertProductionClosedWithdrawalContainment();
  // Single-owner audit line: which of the shared-DB singleton resources this
  // instance holds (see scheduler-ownership.ts). Must stay one greppable line.
  Logger.log(describeSchedulerOwnership(), 'Bootstrap');
  const posthogLogger = resolveNestLoggerForPostHog();
  return posthogLogger ? { logger: posthogLogger } : {};
}
