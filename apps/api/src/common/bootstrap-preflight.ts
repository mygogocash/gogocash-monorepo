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
import { describeRewardedAdsPermitIssuance } from '../ads/rewarded-ads-enabled';
import { describeInboundHoldMode } from '../migration/inbound-hold';
import { describeShadowReadMode } from '../migration/shadow-read';
import { assertLegacyCronDisabledJobs } from './legacy-cron-gate';
import { describeMaintenanceMode } from './maintenance-mode';
import { describeMongoAppName } from './mongo-app-name';
import {
  describeDeployIdentityConflicts,
  describePlatformIdentity,
} from './platform-identity';
import { assertNestProcessRole, type NestEntryPoint } from './process-role';
import {
  assertLegacyWriteFence,
  describeLegacyWriteFence,
} from './migration-write-fence';

/**
 * Shared safety prologue for BOTH entry points: src/main.ts (HTTP) and
 * src/worker.ts (application context, owns the money crons once split).
 *
 * Every boot-time invariant must live here, not in one entry file — a guard
 * added only to main.ts would protect the HTTP service while the worker runs
 * the very jobs the guard exists for. Each entry point names itself
 * (`'api'` or `'worker'`) so the cron-ownership check (process-role.ts) knows
 * which process it guards. Returns the NestFactory options carrying the
 * PostHog dual-write logger when POSTHOG_LOGS_ENABLED.
 */
export function runBootstrapPreflight(entryPoint: NestEntryPoint): {
  logger?: NonNullable<ReturnType<typeof resolveNestLoggerForPostHog>>;
} {
  assertProductionClosedWithdrawalContainment();
  // Migration P1 step 3: a DEPLOY_* name that disagrees with the Railway name
  // it stands in for is a warning, never a refusal; the Railway name decides.
  // Inert while no DEPLOY_* name is set.
  const identityConflicts = describeDeployIdentityConflicts();
  if (identityConflicts) Logger.warn(identityConflicts, 'Bootstrap');
  // Migration P1 step 4: a LEGACY_CRON_DISABLED_JOBS entry that names no job
  // would leave the job it meant running beside its new owner. Inert unset.
  assertLegacyCronDisabledJobs();
  // Cron-ownership boot check: with NEST_PROCESS_ROLE declared, an API
  // process must have the legacy crons and the Telegram poller off, and a
  // worker that owns the crons must have an owner name. Inert while unset.
  assertNestProcessRole(entryPoint);
  // Migration P1 step 5: a driver write fence that names a non-W1 collection,
  // a list without a mode or a misspelt mode refuses to boot, before any audit
  // line. Inert while LEGACY_WRITE_FENCE and LEGACY_WRITE_FENCE_MODE are unset.
  assertLegacyWriteFence();
  // Single-owner audit line: which of the shared-DB singleton resources this
  // instance holds (see scheduler-ownership.ts). Must stay one greppable line.
  Logger.log(describeSchedulerOwnership(), 'Bootstrap');
  // Money-path gate audit line. Belongs beside the ownership line and in the
  // SHARED preflight: the worker runs the withdrawal crons, so both entry
  // points must state which mode they booted in.
  Logger.log(describePayoutValidationMode(), 'Bootstrap');
  // The driver appName both entry points announce to Mongo (#3015), so the
  // G0-b census can be checked against the deploy that produced it.
  Logger.log(describeMongoAppName(), 'Bootstrap');
  // Which name decided the deployment identity; logged only when a
  // platform-neutral name is set, so Railway's boot logs stay as they were.
  const platformIdentity = describePlatformIdentity();
  if (platformIdentity) Logger.log(platformIdentity, 'Bootstrap');
  // The driver write fence's mode and collections, logged only when configured.
  const writeFence = describeLegacyWriteFence();
  if (writeFence) Logger.log(writeFence, 'Bootstrap');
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
  // HTTP only: the maintenance guard refuses requests; the worker serves none.
  Logger.log(describeMaintenanceMode(), 'Bootstrap');
  // HTTP only: the worker serves no rewarded-ad permit route (#3011).
  Logger.log(describeRewardedAdsPermitIssuance(), 'Bootstrap');
  // HTTP only: the inbound hold captures provider callbacks (#3011 X5).
  Logger.log(describeInboundHoldMode(), 'Bootstrap');
  // HTTP only: lag-aware shadow reads on safe GETs (#3011 §9.5).
  Logger.log(describeShadowReadMode(), 'Bootstrap');
  Logger.log(describePlayIntegrityMode(), 'Bootstrap');
  Logger.log(describePlayIntegrityBlockSignals(), 'Bootstrap');
  Logger.log(describePlayIntegrityCertDigests(), 'Bootstrap');
  const decoderAlarm = playIntegrityDecoderAlarm();
  if (decoderAlarm) Logger.error(decoderAlarm, 'Bootstrap');
}
