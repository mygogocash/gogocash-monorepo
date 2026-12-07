import type { PushNotificationPayload } from '@gogocash/contracts';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { maskPushToken, resolveExpoPushCredentials } from './push-enabled';
import {
  DEFAULT_PUSH_SEND_TIMEOUT_MS,
  PushSendTimeoutError,
  withSendTimeout,
  type PushReceiptOutcome,
  type PushSendResult,
  type PushTarget,
  type PushTransportAdapter,
} from './push-transport';

/**
 * The Expo wire shapes this adapter depends on, declared locally.
 *
 * Not imported from `expo-server-sdk`: the package is ESM-only and this app
 * compiles to CommonJS, so even a type-only import needs a `resolution-mode`
 * attribute that TypeScript rejects here. These are the documented request and
 * ticket/receipt shapes (docs.expo.dev "Message request format"), narrowed to
 * what is actually used, and the concrete SDK client is adapted to them at the
 * one construction site below.
 */
export type ExpoPushMessage = {
  to: string;
  title?: string;
  body?: string;
  sound?: string | null;
  priority?: 'default' | 'normal' | 'high';
  data?: Record<string, unknown>;
};

/** The subset of Expo's error codes this adapter classifies. */
export type ExpoPushErrorCode =
  | 'DeveloperError'
  | 'DeviceNotRegistered'
  | 'ExpoError'
  | 'InvalidCredentials'
  | 'MessageRateExceeded'
  | 'MessageTooBig'
  | 'ProviderError';

export type ExpoPushErrorReceipt = {
  status: 'error';
  message?: string;
  details?: { error?: ExpoPushErrorCode; expoPushToken?: string };
};

export type ExpoPushTicket =
  { status: 'ok'; id: string } | ExpoPushErrorReceipt;

export type ExpoPushReceipt = { status: 'ok' } | ExpoPushErrorReceipt;

/** Minimal surface of `Expo` this adapter uses, so a spec can substitute it. */
export interface ExpoPushClient {
  chunkPushNotifications(messages: ExpoPushMessage[]): ExpoPushMessage[][];
  sendPushNotificationsAsync(
    messages: ExpoPushMessage[],
  ): Promise<ExpoPushTicket[]>;
  chunkPushNotificationReceiptIds(receiptIds: string[]): string[][];
  getPushNotificationReceiptsAsync(
    receiptIds: string[],
  ): Promise<Record<string, ExpoPushReceipt>>;
}

/**
 * Async because `expo-server-sdk` v7 is ESM-only and this app compiles to
 * CommonJS: the class can only be reached through a dynamic `import()`, the
 * same way `pdpa-export.service.ts` loads `archiver`. Loading it lazily also
 * keeps the SDK out of the boot path of a deployment that never sends a push.
 */
export type ExpoPushClientFactory = (
  accessToken: string,
) => Promise<ExpoPushClient>;

/**
 * How each Expo error code is treated.
 *
 * `DeviceNotRegistered` is the ONLY code that deletes a device row: it is Expo
 * telling us the installation is gone (app uninstalled, token rotated), so the
 * address is dead forever and every future fan-out would pay for it.
 *
 * The rest are split by whether a replay could ever succeed.
 * `MessageRateExceeded` and `ProviderError`/`ExpoError` are the push service
 * being busy or briefly broken — retrying is correct, and pruning would delete
 * live devices during an Expo incident. `DeveloperError`, `InvalidCredentials`
 * and `MessageTooBig` describe OUR request, so replaying it unchanged just
 * burns attempts; they surface as `permanent` for an operator to fix, and
 * deliberately do not touch the device row — a bad access token is not evidence
 * that a member's phone is gone.
 */
const EXPO_ERROR_OUTCOMES = {
  DeviceNotRegistered: 'prune',
  MessageRateExceeded: 'retryable',
  ProviderError: 'retryable',
  ExpoError: 'retryable',
  DeveloperError: 'permanent',
  InvalidCredentials: 'permanent',
  MessageTooBig: 'permanent',
} as const satisfies Record<string, PushSendResult['outcome']>;

function classifyTicketError(ticket: ExpoPushErrorReceipt): {
  outcome: PushSendResult['outcome'];
  reason: string;
} {
  const code = ticket.details?.error;
  const mapped = code ? EXPO_ERROR_OUTCOMES[code] : undefined;
  // An unrecognised code is treated as transient on purpose: Expo can add a new
  // one, and the fail-safe answer for an unknown failure is "try again later",
  // never "delete the member's device".
  return { outcome: mapped ?? 'retryable', reason: code ?? 'expo_error' };
}

/** iOS/Android transport. */
@Injectable()
export class ExpoPushAdapter implements PushTransportAdapter {
  readonly transport = 'expo' as const;

  private readonly logger = new Logger(ExpoPushAdapter.name);

  constructor(
    // Nest has no token for a bare function, so the seam must be declared
    // optional: DI passes nothing and the default below is what production
    // uses. Only specs supply a factory.
    @Optional()
    private readonly createClient: ExpoPushClientFactory = async (
      accessToken,
    ) => {
      const { default: Expo } = await import('expo-server-sdk');
      // The access token never leaves this closure: it is not stored on the
      // instance, not logged, and not echoed in any error path below.
      return new Expo({ accessToken }) as unknown as ExpoPushClient;
    },
    @Optional()
    private readonly sendTimeoutMs: number = DEFAULT_PUSH_SEND_TIMEOUT_MS,
  ) {}

  isConfigured(env: NodeJS.Dict<string> = process.env): boolean {
    return resolveExpoPushCredentials(env) !== null;
  }

  async send(
    targets: readonly PushTarget[],
    payload: PushNotificationPayload,
  ): Promise<readonly PushSendResult[]> {
    if (targets.length === 0) return [];

    const credentials = resolveExpoPushCredentials();
    if (!credentials) {
      // Fail closed, and as `permanent` rather than `retryable`: queueing a
      // retry for a missing secret would build a backlog that only an operator
      // can drain, and the notification is stale by the time they do.
      return targets.map((target) => ({
        deviceId: target.deviceId,
        transport: this.transport,
        outcome: 'permanent' as const,
        reason: 'expo_not_configured',
      }));
    }

    let client: ExpoPushClient;
    try {
      client = await this.createClient(credentials.accessToken);
    } catch {
      return this.allRetryable(targets, 'expo_client_unavailable');
    }

    // One message per device, then chunked by the SDK to Expo's batch limit.
    // Tickets come back positionally per chunk, so a ticket is mapped back to
    // its device through the message's `to` token.
    const targetByMessage = new Map<ExpoPushMessage, PushTarget>();
    const messages = targets.map((target) => {
      const message = this.buildMessage(target, payload);
      targetByMessage.set(message, target);
      return message;
    });

    let chunks: ExpoPushMessage[][];
    try {
      chunks = client.chunkPushNotifications(messages);
    } catch {
      return this.allRetryable(targets, 'expo_chunk_failed');
    }

    const results: PushSendResult[] = [];
    for (const chunk of chunks) {
      const chunkTargets = chunk.flatMap((message) => {
        const target = targetByMessage.get(message);
        return target ? [target] : [];
      });

      let tickets: ExpoPushTicket[];
      try {
        tickets = await withSendTimeout(
          client.sendPushNotificationsAsync(chunk),
          this.sendTimeoutMs,
          'Expo push',
        );
      } catch (error) {
        // A whole-chunk failure is a transport failure, not a device failure:
        // every device in this chunk is still presumed live. Remaining chunks
        // continue, because one member's tablet must not cost them their phone.
        const reason =
          error instanceof PushSendTimeoutError
            ? 'expo_timeout'
            : 'expo_chunk_rejected';
        this.logger.warn(
          `Expo push chunk rejected (${chunkTargets.length} device(s)): ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        );
        results.push(...this.allRetryable(chunkTargets, reason));
        continue;
      }

      chunk.forEach((message, index) => {
        const target = targetByMessage.get(message);
        if (!target) {
          this.logger.error(
            `Expo push chunk contained an unmapped message at index ${index}; its ticket was ignored.`,
          );
          return;
        }
        const ticket = tickets[index];
        if (!ticket) {
          // Expo returned fewer tickets than messages. Delivery is unprovable,
          // so treat it as transient rather than assume either outcome.
          results.push({
            deviceId: target.deviceId,
            transport: this.transport,
            outcome: 'retryable',
            reason: 'expo_ticket_missing',
          });
          return;
        }
        if (ticket.status === 'ok') {
          results.push({
            deviceId: target.deviceId,
            transport: this.transport,
            outcome: 'sent',
            receiptId: ticket.id,
          });
          return;
        }
        const { outcome, reason } = classifyTicketError(ticket);
        this.logger.warn(
          `Expo push rejected device ${maskPushToken(target.token)}: ${reason}`,
        );
        results.push({
          deviceId: target.deviceId,
          transport: this.transport,
          outcome,
          reason,
        });
      });
    }

    return results;
  }

  /**
   * Ask Expo what became of tickets it accepted earlier.
   *
   * A ticket only proves Expo took the message; APNs/FCM can still report the
   * installation as gone minutes later, and that receipt is the second place
   * `DeviceNotRegistered` appears. Kept as an explicit call rather than a cron:
   * receipts only become available after a delay, and scheduling that sweep is
   * rollout work, so nothing here runs on a timer today.
   */
  async readReceipts(
    receiptIds: readonly string[],
  ): Promise<readonly PushReceiptOutcome[]> {
    const ids = receiptIds.filter((id) => id.trim().length > 0);
    if (ids.length === 0) return [];

    const credentials = resolveExpoPushCredentials();
    if (!credentials) return [];

    let client: ExpoPushClient;
    try {
      client = await this.createClient(credentials.accessToken);
    } catch {
      return [];
    }

    let chunks: string[][];
    try {
      chunks = client.chunkPushNotificationReceiptIds([...ids]);
    } catch {
      return [];
    }

    const outcomes: PushReceiptOutcome[] = [];
    for (const chunk of chunks) {
      let receipts: Record<string, ExpoPushReceipt>;
      try {
        receipts = await client.getPushNotificationReceiptsAsync(chunk);
      } catch (error) {
        // A failed receipt read tells us nothing about the devices, so it
        // yields nothing rather than a guess. The caller keeps the ticket ids.
        this.logger.warn(
          `Expo receipt read failed: ${
            error instanceof Error ? error.name : 'unknown error'
          }`,
        );
        continue;
      }

      for (const [receiptId, receipt] of Object.entries(receipts ?? {})) {
        if (receipt?.status === 'ok') {
          outcomes.push({ receiptId, outcome: 'sent' });
          continue;
        }
        const { outcome, reason } = classifyTicketError(
          receipt as ExpoPushErrorReceipt,
        );
        outcomes.push({
          receiptId,
          // `permanent` is not a receipt outcome: by receipt time the request
          // is long gone, so the only actionable answers are "prune it" and
          // "nothing to do".
          outcome: outcome === 'prune' ? 'prune' : 'retryable',
          reason,
        });
      }
    }

    return outcomes;
  }

  private buildMessage(
    target: PushTarget,
    payload: PushNotificationPayload,
  ): ExpoPushMessage {
    return {
      to: target.token,
      title: payload.title,
      body: payload.body,
      sound: 'default',
      // Money notifications are acted on, not digested: a payout confirmation
      // that arrives in tomorrow's batch is a support ticket.
      priority: 'high',
      data: {
        ...(payload.tag ? { tag: payload.tag } : {}),
        ...(payload.path ? { path: payload.path } : {}),
        ...(payload.data ?? {}),
      },
    };
  }

  private allRetryable(
    targets: readonly PushTarget[],
    reason: string,
  ): PushSendResult[] {
    return targets.map((target) => ({
      deviceId: target.deviceId,
      transport: this.transport,
      outcome: 'retryable' as const,
      reason,
    }));
  }
}
