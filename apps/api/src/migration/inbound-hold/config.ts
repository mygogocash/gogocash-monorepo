/**
 * Inbound hold switch (#3011 X5, plan §9.1, decision 14). Fail-closed and
 * opt-in: only the literal `1` turns the hold on, so a typo or a stray
 * `true` can never capture provider traffic. Unset (the default) leaves every
 * hold-listed route on its live handler.
 */

type Env = Readonly<Record<string, string | undefined>>;

export type InboundHoldMode = {
  readonly enabled: boolean;
  /** Raw config spelling for the boot line: unset, 1, or other. */
  readonly config: 'unset' | '1' | 'other';
};

export function readInboundHoldMode(env: Env = process.env): InboundHoldMode {
  const raw = env.INBOUND_HOLD_ENABLED;
  if (raw === undefined) return { enabled: false, config: 'unset' };
  if (raw === '1') return { enabled: true, config: '1' };
  return { enabled: false, config: 'other' };
}

/** One boot line. The raw value is never echoed beyond unset / 1 / other. */
export function describeInboundHoldMode(env: Env = process.env): string {
  const { enabled, config } = readInboundHoldMode(env);
  return `inbound-hold mode=${enabled ? 'on' : 'off'} config=${config}`;
}
