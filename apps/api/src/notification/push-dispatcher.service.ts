import { createHash } from 'node:crypto';

import type {
  PushNotificationPayload,
  PushTransport,
  UserLocale,
  WebPushSubscription,
} from '@gogocash/contracts';
import { normalizeUserLocale } from '@gogocash/contracts';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { ExpoPushAdapter } from './expo-push.adapter';
import { ExpoReceiptReconcilerService } from './expo-receipt-reconciler.service';
import { isPushEnabled, maskPushToken } from './push-enabled';
import type {
  PushSendResult,
  PushTarget,
  PushTransportAdapter,
} from './push-transport';
import { WebPushAdapter } from './web-push.adapter';
import {
  WEB_PUSH_ENDPOINT_NOT_ALLOWED,
  isAllowedWebPushEndpoint,
} from './web-push-endpoint';
import { PushDevice } from './schemas/push-device.schema';
import { PushOutbox, PushOutboxDocument } from './schemas/push-outbox.schema';

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** Mongo's duplicate-key error code. */
const DUPLICATE_KEY = 11000;

function pushNotificationTag(identity: string): string {
  const digest = createHash('sha256')
    .update(String(identity ?? '').trim())
    .digest('hex')
    .slice(0, 24);
  return `gogocash-${digest}`;
}

/**
 * First retry delay. The consumer owns the escalation from here; the constant
 * lives with the dispatcher because the dispatcher writes the first row.
 */
const PUSH_RETRY_BASE_BACKOFF_MS = 30_000;

export type PushDispatchStatus =
  /** Every reachable device accepted the notification. */
  | 'sent'
  /** At least one device accepted and at least one did not. */
  | 'partial'
  /** `PUSH_ENABLED` is not the literal `'1'`. */
  | 'skipped_disabled'
  /** The member has no device rows, or none on a configured transport. */
  | 'skipped_no_devices'
  /** No transport has usable secrets. */
  | 'skipped_unconfigured'
  /** No device accepted, and the caller should expect nothing to arrive. */
  | 'failed';

export interface PushDispatchSummary {
  readonly status: PushDispatchStatus;
  readonly attempted: number;
  readonly sent: number;
  /** Devices whose failure was transient and now have a retry row. */
  readonly retried: number;
  /** Device rows hard-deleted because the push service said they are gone. */
  readonly pruned: number;
  /** Devices whose failure can never succeed on replay. */
  readonly failed: number;
}

export interface PushDispatchRequest {
  readonly userId: string;
  /**
   * Stable identity of the business OCCURRENCE plus channel, e.g.
   * `withdrawal.paid:push:<withdrawalId>`. Used to key retry rows so a repeated
   * dispatch of one occurrence cannot accumulate duplicate retries.
   */
  readonly dedupeKey: string;
  /**
   * Called once per DISTINCT device locale.
   *
   * A function rather than a value because one member can hold a Thai phone and
   * an English browser, and the copy must follow the device. Callers pass a thin
   * wrapper over `renderNotificationCopy(...).push` — this service never renders
   * or translates copy itself.
   */
  readonly payload: (locale: UserLocale) => PushNotificationPayload;
}

/**
 * The seam Phase 5 (campaign fan-out) and the money paths both call.
 *
 * Phase 5 must call `dispatchToUser` once per recipient from inside its own
 * leased `campaign_outbox` job — never in one unbounded loop over an audience.
 * One call is one member's devices; batching recipients is the outbox's job, and
 * every call already fails closed and never throws, so a campaign job can treat
 * a non-`sent` status as data rather than an error.
 */
export interface PushDispatcher {
  dispatchToUser(request: PushDispatchRequest): Promise<PushDispatchSummary>;
  /**
   * Send to already-resolved devices, applying prunes. Used by the retry
   * consumer, which owns its own row's attempt accounting.
   */
  deliverToTargets(
    targets: readonly PushTarget[],
    payload:
      | PushNotificationPayload
      | ((locale: UserLocale) => PushNotificationPayload),
  ): Promise<readonly PushSendResult[]>;
}

type DeviceRow = {
  _id: Types.ObjectId;
  transport?: string;
  token?: string;
  subscription?: WebPushSubscription;
  locale?: string;
  last_seen_at?: Date;
  endpoint_refused_at?: Date;
};

/**
 * #5862 L5: a row the web adapter already refused for its host, and whose
 * host is still not on the list. It is kept but not sent to, so it is not
 * tried, or logged, on every send. Once the host is allowed it is sent again.
 */
function isRefusedWebEndpoint(row: DeviceRow): boolean {
  return (
    row.transport === 'web' &&
    Boolean(row.endpoint_refused_at) &&
    !isAllowedWebPushEndpoint(row.subscription?.endpoint)
  );
}

function seenAt(row: DeviceRow): number {
  return row.last_seen_at instanceof Date ? row.last_seen_at.getTime() : 0;
}

/**
 * Fan-out to one member's devices, across both transports.
 *
 * Three rules, matching `NotificationService.dispatch` because this runs inside
 * it:
 *  1. NEVER THROWS. Every failure resolves to a status.
 *  2. FAILS CLOSED. Kill switch off, no secrets, no devices -> silently send
 *     nothing. There is no fallback path that sends anyway.
 *  3. PARTIAL FAILURE IS NORMAL. A member holds several devices; one failing
 *     must not abort the others, and each device's outcome is decided
 *     independently.
 */
@Injectable()
export class PushDispatcherService implements PushDispatcher {
  private readonly logger = new Logger(PushDispatcherService.name);

  private readonly adapters: readonly PushTransportAdapter[];
  private outboxIndexSetup?: Promise<void>;

  constructor(
    @InjectModel(PushDevice.name)
    private readonly deviceModel: Model<PushDevice>,
    @InjectModel(PushOutbox.name)
    private readonly outboxModel: Model<PushOutboxDocument>,
    expo: ExpoPushAdapter,
    web: WebPushAdapter,
    private readonly receiptReconciler: ExpoReceiptReconcilerService,
  ) {
    this.adapters = [expo, web];
  }

  async dispatchToUser(
    request: PushDispatchRequest,
  ): Promise<PushDispatchSummary> {
    const empty = (status: PushDispatchStatus): PushDispatchSummary => ({
      status,
      attempted: 0,
      sent: 0,
      retried: 0,
      pruned: 0,
      failed: 0,
    });

    try {
      if (!isPushEnabled()) return empty('skipped_disabled');

      const userId = String(request.userId ?? '').trim();
      if (!EXACT_OBJECT_ID_HEX.test(userId)) return empty('skipped_no_devices');
      const userObjectId = new Types.ObjectId(userId);

      const configured = this.adapters.filter((adapter) =>
        adapter.isConfigured(),
      );
      if (configured.length === 0) return empty('skipped_unconfigured');

      const rows = (await this.deviceModel
        .find({ user_id: userObjectId })
        .lean()) as unknown as DeviceRow[];
      const targets = this.toTargets(rows ?? []).filter((target) =>
        configured.some((adapter) => adapter.transport === target.transport),
      );
      if (targets.length === 0) return empty('skipped_no_devices');

      const tag = pushNotificationTag(request.dedupeKey);
      const payload = (locale: UserLocale): PushNotificationPayload => ({
        ...request.payload(locale),
        tag,
      });
      const results = await this.deliverToTargets(targets, payload);

      const byDevice = new Map(
        targets.map((target) => [target.deviceId, target]),
      );
      let retried = 0;
      for (const result of results) {
        if (result.outcome !== 'retryable') continue;
        const target = byDevice.get(result.deviceId);
        if (!target) continue;
        const queued = await this.enqueueRetry({
          userObjectId,
          target,
          dedupeKey: request.dedupeKey,
          payload: payload(target.locale),
          reason: result.reason,
        });
        if (queued) retried += 1;
      }

      const sent = results.filter((r) => r.outcome === 'sent').length;
      const pruned = results.filter((r) => r.outcome === 'prune').length;
      const failed = results.filter((r) => r.outcome === 'permanent').length;

      return {
        status: this.summarize(sent, results.length),
        attempted: results.length,
        sent,
        retried,
        pruned,
        failed,
      };
    } catch (error) {
      // Reached only if Mongo itself fails: the adapters do not throw. Push must
      // never be the reason a money path reports a failure.
      this.logger.error(
        `Push dispatch failed before delivery: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
      return empty('failed');
    }
  }

  /**
   * Send to resolved devices and act on the permanent verdicts.
   *
   * `payload` may be a function so a caller can render per locale without this
   * service knowing the copy catalog; a plain payload is accepted for the retry
   * path, which replays copy rendered at the original send.
   */
  async deliverToTargets(
    targets: readonly PushTarget[],
    payload:
      | PushNotificationPayload
      | ((locale: UserLocale) => PushNotificationPayload),
  ): Promise<readonly PushSendResult[]> {
    const resolve: (locale: UserLocale) => PushNotificationPayload =
      typeof payload === 'function' ? payload : () => payload;

    const results: PushSendResult[] = [];
    for (const adapter of this.adapters) {
      const forAdapter = targets.filter(
        (target) => target.transport === adapter.transport,
      );
      if (forAdapter.length === 0) continue;

      // Grouped by (transport, locale) so a chunked Expo batch carries one
      // language, and a Thai handset never receives the English string because
      // it shared a batch with an English one.
      for (const [locale, group] of this.groupByLocale(forAdapter)) {
        if (
          adapter.transport === 'expo' &&
          !(await this.receiptReconciler.prepareForSend())
        ) {
          results.push(
            ...group.map((target) => ({
              deviceId: target.deviceId,
              transport: target.transport,
              outcome: 'permanent' as const,
              reason: 'expo_receipt_index_not_ready',
            })),
          );
          continue;
        }
        try {
          const sent = await adapter.send(group, resolve(locale));
          results.push(...sent);
          if (adapter.transport === 'expo') {
            await this.receiptReconciler.recordTickets(group, sent);
          }
        } catch (error) {
          // The adapter contract forbids throwing; honoured defensively so a
          // bug in one transport cannot lose the other transport's results.
          this.logger.error(
            `Push adapter ${adapter.transport} threw: ${
              error instanceof Error ? error.name : 'unknown error'
            }`,
          );
          results.push(
            ...group.map((target) => ({
              deviceId: target.deviceId,
              transport: target.transport,
              outcome: 'retryable' as const,
              reason: 'adapter_threw',
            })),
          );
        }
      }
    }

    await this.pruneDevices(results);
    await this.markRefusedEndpoints(results);
    return results;
  }

  /**
   * #5862 L5: mark each web row the adapter refused for its endpoint host, so
   * later fan-outs skip it (`isRefusedWebEndpoint`) instead of trying and
   * logging it on every send. The row is kept, never deleted: it is member
   * data, and a host added to the list later reaches it again. Only a row not
   * yet marked is written, and the warning is logged only when a row was
   * marked, so each row is logged once.
   */
  private async markRefusedEndpoints(
    results: readonly PushSendResult[],
  ): Promise<void> {
    const ids = results
      .filter(
        (result) =>
          result.transport === 'web' &&
          result.outcome === 'permanent' &&
          result.reason === WEB_PUSH_ENDPOINT_NOT_ALLOWED,
      )
      .map((result) => result.deviceId)
      .filter((id) => EXACT_OBJECT_ID_HEX.test(id))
      .map((id) => new Types.ObjectId(id));
    if (ids.length === 0) return;

    try {
      const marked = await this.deviceModel.updateMany(
        {
          _id: mongoose.trusted({ $in: ids }),
          transport: 'web',
          endpoint_refused_at: mongoose.trusted({ $exists: false }),
        },
        { $set: { endpoint_refused_at: new Date() } },
      );
      const count = Number(marked?.modifiedCount ?? 0);
      if (count > 0) {
        this.logger.warn(
          `Web push: ${count} device(s) with an endpoint outside the push services are kept and no longer sent to.`,
        );
      }
    } catch (error) {
      // The notification outcome is already decided; the row is marked on a
      // later send.
      this.logger.warn(
        `Could not mark ${ids.length} web push device(s) with an endpoint outside the push services: ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }

  /**
   * Hard-delete every device the push service declared gone.
   *
   * Deletion, not a flag: `DeviceNotRegistered` and `410 Gone` mean the address
   * will never work again, and the collection's identity is the token — a
   * tombstoned row would block the same member re-registering that device after
   * a reinstall.
   */
  private async pruneDevices(
    results: readonly PushSendResult[],
  ): Promise<void> {
    const ids = results
      .filter((result) => result.outcome === 'prune')
      .map((result) => result.deviceId)
      .filter((id) => EXACT_OBJECT_ID_HEX.test(id))
      .map((id) => new Types.ObjectId(id));
    if (ids.length === 0) return;

    try {
      await this.deviceModel.deleteMany({
        _id: mongoose.trusted({ $in: ids }),
      });
      // Any retry already queued for a now-deleted device is dead work.
      await this.outboxModel.updateMany(
        {
          device_id: mongoose.trusted({ $in: ids }),
          status: mongoose.trusted({ $in: ['retryable', 'leased'] }),
        },
        {
          $set: {
            status: 'completed',
            completed_at: new Date(),
            error_class: 'device_pruned',
          },
          $unset: { lease_token: 1, lease_expires_at: 1 },
        },
      );
    } catch (error) {
      // A failed prune is not a failed send: the notification already left. The
      // dead row is retried on the next fan-out.
      this.logger.warn(
        `Could not prune ${ids.length} unreachable push device(s): ${
          error instanceof Error ? error.name : 'unknown error'
        }`,
      );
    }
  }

  /** Insert one retry row, treating a duplicate as already-queued. */
  private async enqueueRetry(args: {
    userObjectId: Types.ObjectId;
    target: PushTarget;
    dedupeKey: string;
    payload: PushNotificationPayload;
    reason?: string;
  }): Promise<boolean> {
    const dedupeKey = String(args.dedupeKey ?? '').trim();
    if (!dedupeKey) {
      // Without an occurrence identity a retry row cannot be deduplicated, and
      // an undeduplicated retry can notify a member twice. Drop the retry
      // rather than risk it — one missing push beats one duplicate.
      this.logger.warn(
        'Push retry skipped: dispatch carried no dedupe key, so a retry could duplicate.',
      );
      return false;
    }

    try {
      await this.ensureOutboxIndexes();
      await this.outboxModel.create({
        user_id: args.userObjectId,
        device_id: new Types.ObjectId(args.target.deviceId),
        transport: args.target.transport,
        idempotency_key: `${dedupeKey}:${args.target.deviceId}`,
        payload: { ...args.payload },
        locale: args.target.locale,
        status: 'retryable',
        attempts: 1,
        available_at: new Date(Date.now() + PUSH_RETRY_BASE_BACKOFF_MS),
        ...(args.reason ? { error_class: args.reason } : {}),
      });
      return true;
    } catch (error) {
      if ((error as { code?: number })?.code === DUPLICATE_KEY) return false;
      this.logger.warn(
        `Could not queue push retry for device ${maskPushToken(
          args.target.token,
        )}: ${error instanceof Error ? error.name : 'unknown error'}`,
      );
      return false;
    }
  }

  private async ensureOutboxIndexes(): Promise<void> {
    this.outboxIndexSetup ??= this.outboxModel.createIndexes().then(
      () => undefined,
      (error: unknown) => {
        this.outboxIndexSetup = undefined;
        throw error;
      },
    );
    return this.outboxIndexSetup;
  }

  /**
   * Device rows to send targets, de-duplicated by token.
   *
   * The unique `token` index is staged behind `push-device-index.migration.ts`
   * and is NOT applied in production yet, so two concurrent registrations of one
   * handset can currently leave two rows carrying the same token. Sending to
   * both would notify the member twice for one occurrence — exactly the failure
   * the email path spends an idempotency ledger to prevent. Collapsing by token
   * here makes the send correct whether or not an operator has applied the
   * index; the newest `last_seen_at` wins, because that row carries the
   * member's current locale.
   */
  private toTargets(rows: readonly DeviceRow[]): PushTarget[] {
    const byToken = new Map<string, DeviceRow>();
    for (const row of rows) {
      const token = String(row.token ?? '').trim();
      if (!token) continue;
      const transport = String(row.transport ?? '');
      if (transport !== 'expo' && transport !== 'web') continue;
      if (isRefusedWebEndpoint(row)) continue;

      const existing = byToken.get(token);
      if (!existing || seenAt(row) >= seenAt(existing)) {
        byToken.set(token, row);
      }
    }

    return [...byToken.values()].map((row) => ({
      deviceId: String(row._id),
      transport: row.transport as PushTransport,
      token: String(row.token),
      ...(row.subscription ? { subscription: row.subscription } : {}),
      // Phase 2 always writes a locale; normalized defensively so a legacy or
      // hand-edited row cannot make a transport render in a blank language.
      locale: normalizeUserLocale(row.locale),
    }));
  }

  private groupByLocale(
    targets: readonly PushTarget[],
  ): Map<UserLocale, PushTarget[]> {
    const groups = new Map<UserLocale, PushTarget[]>();
    for (const target of targets) {
      const group = groups.get(target.locale);
      if (group) group.push(target);
      else groups.set(target.locale, [target]);
    }
    return groups;
  }

  private summarize(sent: number, attempted: number): PushDispatchStatus {
    if (attempted === 0) return 'skipped_no_devices';
    if (sent === attempted) return 'sent';
    if (sent === 0) return 'failed';
    return 'partial';
  }
}
