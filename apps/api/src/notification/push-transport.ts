import type {
  PushNotificationPayload,
  PushTransport,
  UserLocale,
  WebPushSubscription,
} from '@gogocash/contracts';

/**
 * The one interface both push adapters implement, and the vocabulary the
 * dispatcher and the retry outbox share.
 *
 * The interface exists so the dispatcher never branches on transport: Expo and
 * VAPID have nothing in common at the wire level (chunked JSON batches with
 * tickets and receipts, versus one encrypted HTTP request per subscription), so
 * the shared shape is deliberately narrow — "here are some devices and one
 * rendered payload, tell me per device what happened".
 */

/**
 * What the sender must do next about ONE device.
 *
 * The three failure outcomes are separate because they have different, mutually
 * exclusive consequences, and collapsing any two of them is a real bug:
 *  - `retryable`: the push service was unavailable/rate-limited. Retry later.
 *    Treating this as `prune` deletes a live device over a transient 503.
 *  - `permanent`: the request itself is wrong (payload too big, bad
 *    credentials). Retrying re-sends the same doomed request forever.
 *  - `prune`: the remote service says this address no longer exists. The device
 *    row must be DELETED — retrying is guaranteed to fail and keeping the row
 *    means every future fan-out pays for a dead device.
 */
export type PushSendOutcome = 'sent' | 'retryable' | 'permanent' | 'prune';

/** One device, reduced to exactly what a transport needs to reach it. */
export interface PushTarget {
  /** `PushDevice._id` as a string. The retry row references this, not the token. */
  readonly deviceId: string;
  readonly transport: PushTransport;
  /** Expo push token, or the web subscription endpoint. Never logged raw. */
  readonly token: string;
  /** Present for `web` only; `web-push` needs the original key pair verbatim. */
  readonly subscription?: WebPushSubscription;
  readonly locale: UserLocale;
}

export interface PushSendResult {
  readonly deviceId: string;
  readonly transport: PushTransport;
  readonly outcome: PushSendOutcome;
  /**
   * Coarse, non-secret failure bucket for dashboards and the outbox row
   * (`DeviceNotRegistered`, `http_410`, `rate_limited`, ...). Never contains a
   * token, an endpoint, or a credential.
   */
  readonly reason?: string;
  /**
   * Expo receipt id for a successful ticket. Recorded so a later reconciliation
   * can ask Expo whether the message actually landed; `web` has no equivalent.
   */
  readonly receiptId?: string;
}

/**
 * A receipt Expo produced some time after the ticket, classified the same way a
 * send result is.
 */
export interface PushReceiptOutcome {
  readonly receiptId: string;
  readonly outcome: Extract<PushSendOutcome, 'sent' | 'retryable' | 'prune'>;
  readonly reason?: string;
}

export interface PushTransportAdapter {
  readonly transport: PushTransport;
  /**
   * False when this transport's secrets are absent or partial.
   *
   * Checked by the dispatcher BEFORE any device is read, so a missing secret is
   * a silent skip rather than an exception thrown from inside the notification
   * fan-out. Read per call, not cached at construction, so a Railway variable
   * change needs no redeploy.
   */
  isConfigured(env?: NodeJS.Dict<string>): boolean;
  /**
   * Send one payload to many devices of THIS transport.
   *
   * Contract: never throws, and always returns exactly one result per target in
   * any order. A member holds several devices and one of them failing must not
   * cost them the others, so an adapter converts every error — including a
   * whole-batch network failure — into per-device outcomes.
   */
  send(
    targets: readonly PushTarget[],
    payload: PushNotificationPayload,
  ): Promise<readonly PushSendResult[]>;
}

/**
 * Bound outbound push HTTP calls well below the 30s outbox lease (#6640), so
 * a stalled upstream never outlives the lease and triggers duplicate delivery.
 */
export const DEFAULT_PUSH_SEND_TIMEOUT_MS = 15_000;

export class PushSendTimeoutError extends Error {
  constructor(label: string, timeoutMs: number) {
    super(`${label} timed out after ${timeoutMs}ms`);
    this.name = 'PushSendTimeoutError';
  }
}

export async function withSendTimeout<T>(
  work: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new PushSendTimeoutError(label, timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}
