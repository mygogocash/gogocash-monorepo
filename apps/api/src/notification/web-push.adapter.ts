import type { PushNotificationPayload } from '@gogocash/contracts';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { sendNotification, type PushSubscription } from 'web-push';

import {
  maskPushToken,
  resolveWebPushCredentials,
  type WebPushCredentials,
} from './push-enabled';
import {
  DEFAULT_PUSH_SEND_TIMEOUT_MS,
  PushSendTimeoutError,
  withSendTimeout,
  type PushSendResult,
  type PushTarget,
  type PushTransportAdapter,
} from './push-transport';
import {
  WEB_PUSH_ENDPOINT_NOT_ALLOWED,
  isAllowedWebPushEndpoint,
} from './web-push-endpoint';

/** The one `web-push` call this adapter makes, so a spec can substitute it. */
export type WebPushSender = (args: {
  subscription: PushSubscription;
  payload: string;
  credentials: WebPushCredentials;
}) => Promise<void>;

const DEFAULT_TTL_SECONDS = 3600;

/**
 * Map an HTTP status from a push service to what the sender must do.
 *
 * `404`/`410` are the web equivalent of Expo's `DeviceNotRegistered`: the push
 * service is stating the subscription no longer exists, which is the only
 * status that deletes a device row. Everything else leaves the row alone —
 * deleting a browser subscription over a `429` or a `500` would silently
 * unsubscribe members during someone else's outage.
 *
 * `400`/`401`/`403`/`413` describe OUR request or OUR VAPID keys and can never
 * succeed on replay, so they are `permanent`: an operator fixes the
 * configuration, no attempts are burned, and no device is punished for it.
 */
function classifyStatus(status: number | undefined): {
  outcome: PushSendResult['outcome'];
  reason: string;
} {
  if (status === 404 || status === 410) {
    return { outcome: 'prune', reason: `http_${status}` };
  }
  if (status === 429) return { outcome: 'retryable', reason: 'rate_limited' };
  if (status !== undefined && status >= 500) {
    return { outcome: 'retryable', reason: `http_${status}` };
  }
  if (status !== undefined && status >= 400) {
    return { outcome: 'permanent', reason: `http_${status}` };
  }
  // No status at all is a network/DNS/timeout failure — transient by nature.
  return { outcome: 'retryable', reason: 'network_error' };
}

/** Browser and installed-PWA transport, over VAPID. */
@Injectable()
export class WebPushAdapter implements PushTransportAdapter {
  readonly transport = 'web' as const;

  private readonly logger = new Logger(WebPushAdapter.name);

  constructor(
    // Nest has no token for a bare function, so the seam must be declared
    // optional: DI passes nothing and the default below is what production
    // uses. Only specs supply a sender.
    @Optional()
    private readonly sendOne: WebPushSender = async ({
      subscription,
      payload,
      credentials,
    }) => {
      await sendNotification(subscription, payload, {
        TTL: DEFAULT_TTL_SECONDS,
        // Passed per call rather than through `setVapidDetails`, which mutates
        // module-level state in `web-push`: a process-wide default is a
        // cross-test footgun, and the private key should not outlive the call
        // that needs it.
        vapidDetails: {
          subject: credentials.subject,
          publicKey: credentials.publicKey,
          privateKey: credentials.privateKey,
        },
      });
    },
    @Optional()
    private readonly sendTimeoutMs: number = DEFAULT_PUSH_SEND_TIMEOUT_MS,
  ) {}

  isConfigured(env: NodeJS.Dict<string> = process.env): boolean {
    return resolveWebPushCredentials(env) !== null;
  }

  async send(
    targets: readonly PushTarget[],
    payload: PushNotificationPayload,
  ): Promise<readonly PushSendResult[]> {
    if (targets.length === 0) return [];

    const credentials = resolveWebPushCredentials();
    if (!credentials) {
      // Same reasoning as the Expo adapter: a missing secret is not something a
      // retry can fix, so it must not queue one.
      return targets.map((target) => ({
        deviceId: target.deviceId,
        transport: this.transport,
        outcome: 'permanent' as const,
        reason: 'vapid_not_configured',
      }));
    }

    const body = JSON.stringify({
      title: payload.title,
      body: payload.body,
      ...(payload.tag ? { tag: payload.tag } : {}),
      ...(payload.path ? { path: payload.path } : {}),
      ...(payload.data ? { data: payload.data } : {}),
    });

    // Sent one at a time and settled independently. Web Push has no batch
    // endpoint, and `Promise.all` would abandon the remaining sends on the first
    // rejection — a member with three browsers would lose two of them to one
    // stale subscription.
    const results: PushSendResult[] = [];
    for (const target of targets) {
      results.push(await this.sendToTarget(target, body, credentials));
    }
    return results;
  }

  private async sendToTarget(
    target: PushTarget,
    body: string,
    credentials: WebPushCredentials,
  ): Promise<PushSendResult> {
    const subscription = target.subscription;
    if (!subscription?.endpoint || !subscription.keys?.p256dh) {
      // A `web` row with no usable key pair can never be encrypted for. It is
      // not transient and it is not the push service's fault, so it prunes: the
      // row is unusable by construction and re-registration is the only path
      // back.
      this.logger.warn(
        `Web push device ${maskPushToken(target.token)} has no usable subscription; pruning.`,
      );
      return {
        deviceId: target.deviceId,
        transport: this.transport,
        outcome: 'prune',
        reason: 'subscription_incomplete',
      };
    }

    if (!isAllowedWebPushEndpoint(subscription.endpoint)) {
      // #5862 W-5: never post to a host that is not a browser push service
      // (a row stored before registration checked it). Kept, not pruned, so
      // a host added to the list later reaches it; never retried. Not logged
      // here (#5862 L5): the dispatcher marks the row and logs once, so the
      // row is not tried, or logged, on every later send.
      return {
        deviceId: target.deviceId,
        transport: this.transport,
        outcome: 'permanent',
        reason: WEB_PUSH_ENDPOINT_NOT_ALLOWED,
      };
    }

    try {
      await withSendTimeout(
        this.sendOne({
          subscription: {
            endpoint: subscription.endpoint,
            keys: {
              p256dh: subscription.keys.p256dh,
              auth: subscription.keys.auth,
            },
          },
          payload: body,
          credentials,
        }),
        this.sendTimeoutMs,
        'Web push',
      );
      return {
        deviceId: target.deviceId,
        transport: this.transport,
        outcome: 'sent',
      };
    } catch (error) {
      const status = (error as { statusCode?: number })?.statusCode;
      const { outcome, reason } =
        error instanceof PushSendTimeoutError
          ? ({ outcome: 'retryable', reason: 'web_push_timeout' } as const)
          : classifyStatus(typeof status === 'number' ? status : undefined);
      // Only the masked endpoint and the coarse reason are logged. A
      // `WebPushError` carries the full endpoint and the request headers, so the
      // error object itself must never be handed to the logger.
      this.logger.warn(
        `Web push rejected device ${maskPushToken(target.token)}: ${reason}`,
      );
      return {
        deviceId: target.deviceId,
        transport: this.transport,
        outcome,
        reason,
      };
    }
  }
}
