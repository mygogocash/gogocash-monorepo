import { Logger } from '@nestjs/common';
import { describeSchedulerOwnership } from './scheduler-ownership';
import { assertProductionClosedWithdrawalContainment } from '../withdraw/withdraw-gate';
import { describePayoutValidationMode } from '../withdraw/dto/payout.validators';
import { resolveNestLoggerForPostHog } from '../analytics/logging.nest-logger';
import {
  describePlayIntegrityBlockSignals,
  describePlayIntegrityCertDigests,
  describePlayIntegrityMode,
  playIntegrityDecoderAlarm,
} from '../play-integrity/play-integrity-mode';
import {
  describeDataStoreConfig,
  resolveDataStoreConfig,
} from '../config/data-store.config';
import { assertFirebaseErasureCredentialConfigured } from '../auth/firebase-admin.provider';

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
  // Cron owner must be able to delete Firebase logins on account erasure.
  // Presence check only — never echoes the key. HTTP (CRON_ENABLED=false)
  // skips this: token verify needs no credential.
  assertFirebaseErasureCredentialConfigured();
  const dataStore = resolveDataStoreConfig();
  // Single-owner audit line: which of the shared-DB singleton resources this
  // instance holds (see scheduler-ownership.ts). Must stay one greppable line.
  Logger.log(describeSchedulerOwnership(), 'Bootstrap');
  // Money-path gate audit line. Belongs beside the ownership line and in the
  // SHARED preflight: the worker runs the withdrawal crons, so both entry
  // points must state which mode they booted in.
  Logger.log(describePayoutValidationMode(), 'Bootstrap');
  Logger.log(describeDataStoreConfig(dataStore), 'Bootstrap');
  const posthogLogger = resolveNestLoggerForPostHog();
  return posthogLogger ? { logger: posthogLogger } : {};
}

/**
 * Audit lines for guards that run on the HTTP entry point only (src/main.ts).
 *
 * Deliberately NOT in runBootstrapPreflight: PlayIntegrityGuard sits on HTTP
 * money routes, and the worker serves none and holds no decoder key. There its
 * line would describe a guard that never runs, and the decoder alarm would fire
 * as a false error on every worker boot.
 *
 * The alarm is an error line, never a throw: refusing to boot over Play
 * Integrity would take every other route down with it.
 */
export function runHttpBootstrapPreflight(): void {
  Logger.log(describePlayIntegrityMode(), 'Bootstrap');
  Logger.log(describePlayIntegrityBlockSignals(), 'Bootstrap');
  Logger.log(describePlayIntegrityCertDigests(), 'Bootstrap');
  const decoderAlarm = playIntegrityDecoderAlarm();
  if (decoderAlarm) Logger.error(decoderAlarm, 'Bootstrap');
}
