import { MAINTENANCE_RETRY_AFTER_MAX_SECONDS } from '@gogocash/contracts';

/**
 * The migration freeze's maintenance switch (#3040, plan §9.2). Fail-closed
 * and opt-in: only the literal `1` turns it on, so a typo or a stray
 * `true` can never take customer writes down. Read per call, so tests and a
 * redeploy both see the current value. A Railway variable change redeploys
 * the service, so this is a deploy-time switch, like every env kill switch.
 */
const DEFAULT_RETRY_AFTER_SECONDS = 300;

type Env = Readonly<Record<string, string | undefined>>;

export interface MaintenanceMode {
  readonly enabled: boolean;
  readonly retryAfterSeconds: number;
}

function retryAfter(raw: string | undefined): number {
  if (raw === undefined || !/^[1-9]\d*$/.test(raw)) {
    return DEFAULT_RETRY_AFTER_SECONDS;
  }
  return Math.min(Number(raw), MAINTENANCE_RETRY_AFTER_MAX_SECONDS);
}

export function readMaintenanceMode(env: Env = process.env): MaintenanceMode {
  return {
    enabled: env.MAINTENANCE_MODE_ENABLED === '1',
    retryAfterSeconds: retryAfter(env.MAINTENANCE_RETRY_AFTER_SECONDS),
  };
}

/** One boot line. The raw value is never echoed: unset, 1 or other. */
export function describeMaintenanceMode(env: Env = process.env): string {
  const { enabled, retryAfterSeconds } = readMaintenanceMode(env);
  const raw = env.MAINTENANCE_MODE_ENABLED;
  const config = raw === undefined ? 'unset' : raw === '1' ? '1' : 'other';
  return `maintenance mode=${enabled ? 'on' : 'off'} config=${config} retry_after_seconds=${retryAfterSeconds}`;
}
