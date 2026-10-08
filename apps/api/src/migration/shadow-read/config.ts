/**
 * Lag-aware shadow reads (#3011, plan §9.5). Fail-closed and opt-in: only
 * `DB_SHADOW=postgres` turns shadowing on. Unset (the default) leaves every
 * safe GET on its primary backend alone. Product Nest still has no Postgres
 * driver (decision 17); the interceptor no-ops until a ShadowBackend port is
 * injected, and refuses boot only when the switch is on without a port.
 */

type Env = Readonly<Record<string, string | undefined>>;

export type ShadowReadMode = {
  readonly enabled: boolean;
  readonly target: 'none' | 'postgres';
  /** Raw config spelling for the boot line: unset, postgres, or other. */
  readonly config: 'unset' | 'postgres' | 'other';
};

export function readShadowReadMode(env: Env = process.env): ShadowReadMode {
  const raw = env.DB_SHADOW;
  if (raw === undefined || raw.trim() === '') {
    return { enabled: false, target: 'none', config: 'unset' };
  }
  if (raw === 'postgres') {
    return { enabled: true, target: 'postgres', config: 'postgres' };
  }
  return { enabled: false, target: 'none', config: 'other' };
}

/** One boot line. Never echoes an unexpected raw value beyond unset/postgres/other. */
export function describeShadowReadMode(env: Env = process.env): string {
  const { enabled, config } = readShadowReadMode(env);
  return `db-shadow mode=${enabled ? 'on' : 'off'} config=${config}`;
}
