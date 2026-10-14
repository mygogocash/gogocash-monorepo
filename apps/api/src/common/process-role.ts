import { isLegacyCronEnabled } from './legacy-cron-gate';
import {
  resolveDeployEnvironment,
  resolveNestProcessRole,
  resolveSchedulerOwnerName,
} from './platform-identity';

/**
 * The cron-ownership boot check (migration program P1; amendment A1.20).
 *
 * The legacy money crons have no lock, and they run unless CRON_ENABLED is
 * the literal 'false', unset included (legacy-cron-gate.ts). Railway's
 * services carry their CRON_ENABLED and TELEGRAM_POLLER_ENABLED by hand; a
 * host that starts the API image anywhere else (Cloudflare Containers) would
 * run the crons and the Telegram poller beside the worker the moment one
 * variable was missing. NEST_PROCESS_ROLE lets the deployment declare what
 * each process is, and the shared boot preflight then refuses to start a
 * process whose settings contradict that role:
 *
 * - `api` (dist/main, the HTTP service): CRON_ENABLED and
 *   TELEGRAM_POLLER_ENABLED must both be exactly 'false'.
 * - `worker` (dist/worker): not held to that rule. While it owns the legacy
 *   crons it must have an owner name (SCHEDULER_OWNER_NAME, else
 *   RAILWAY_SERVICE_NAME), so its heartbeat lets the watchdog see it.
 * - Either role: the role must be this entry point's, and the deployment
 *   environment must be stated (DEPLOY_ENV, else RAILWAY_ENVIRONMENT_NAME),
 *   so the identity guards never take a deployed process for a laptop.
 *
 * Unset (or blank), nothing is checked and both entry points boot exactly as
 * they do today. Refusals name variables, never their values.
 */
export type NestEntryPoint = 'api' | 'worker';

const ENTRY_POINT_FILES: Readonly<Record<NestEntryPoint, string>> = {
  api: 'dist/main',
  worker: 'dist/worker',
};

export function assertNestProcessRole(
  entryPoint: NestEntryPoint,
  env: Readonly<Record<string, string | undefined>> = process.env,
): void {
  const role = resolveNestProcessRole(env);
  if (role === 'unset') return;
  if (role === 'invalid') {
    throw new Error(
      'Refusing to start: NEST_PROCESS_ROLE must be the literal api or worker (or unset).',
    );
  }
  if (role !== entryPoint) {
    throw new Error(
      `Refusing to start: NEST_PROCESS_ROLE=${role} does not match the ${entryPoint} entry point (${ENTRY_POINT_FILES[entryPoint]}).`,
    );
  }

  const required: string[] = [];
  if (role === 'api') {
    if (env.CRON_ENABLED !== 'false') required.push('CRON_ENABLED=false');
    if (env.TELEGRAM_POLLER_ENABLED !== 'false') {
      required.push('TELEGRAM_POLLER_ENABLED=false');
    }
  } else if (
    isLegacyCronEnabled(env.CRON_ENABLED ?? '') &&
    !resolveSchedulerOwnerName(env).name
  ) {
    required.push(
      'SCHEDULER_OWNER_NAME (or RAILWAY_SERVICE_NAME) naming the cron owner',
    );
  }
  if (resolveDeployEnvironment(env).source === 'unset') {
    required.push('DEPLOY_ENV (or RAILWAY_ENVIRONMENT_NAME)');
  }
  if (required.length > 0) {
    throw new Error(
      `Refusing to start: NEST_PROCESS_ROLE=${role} requires ${required.join(', ')}.`,
    );
  }
}
