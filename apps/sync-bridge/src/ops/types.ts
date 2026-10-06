/**
 * The operations ports: paging and the dead-man heartbeat (plan §7.3 and
 * §7.5).
 *
 * These are declared structurally and kept identical to the optional ports
 * src/main.ts accepts in `Deps`, so the ops modules compile and test without
 * importing main.ts, and bin/sync-bridge.ts can spread an `Ops` into the
 * dependencies main() receives.
 */

export type AlertKind =
  | "halt"
  | "reseed-required"
  | "route-c-stale"
  | "image-rebuilt"
  | "halt-cleared"
  | "margin-low"
  | "lag-high"
  | "images-missing"
  | "collection-created"
  | "index-drift"
  | "reverse.stray-write"
  | "reverse.lost-write";

export interface Alert {
  readonly kind: AlertKind;
  /** A value-free code: the halt or check code, never a message. */
  readonly code: string;
  /** The namespace the alert concerns, or null. */
  readonly ns: string | null;
}

export interface AlertSink {
  /** Delivers one alert. Never rejects: a delivery failure is reported, not thrown. */
  send(alert: Alert): Promise<void>;
}

export interface Heartbeat {
  /** Signals that the bridge is healthy right now. Never throws. */
  beat(): void;
  /** Silences the heartbeat permanently. Never throws. */
  stop(): void;
}

/** Receives one value-free line per delivery failure: kinds, codes and counts only. */
export type Report = (line: string) => void;
