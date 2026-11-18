import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';

import type { AdminActor } from '../activity/admin-activity.actor';
import type {
  CreateTrackingTestOrderDto,
  UpdateTrackingTestOrderResultDto,
} from './dto/tracking-test-order.dto';
import {
  TRACKING_TEST_ORDER_RESULTS,
  type TrackingTestOrderPlatform,
  type TrackingTestOrderResult,
} from './schemas/tracking-test-order.schema';
import { TrackingTestOrdersPort } from './tracking-test-orders.port';

const TRACKING_TEST_ORDERS_DEFAULT_LIMIT = 100;
export const TRACKING_TEST_ORDERS_MAX_LIMIT = 200;
/** A test purchase is recorded on the day or later, never ahead of time. */
const FUTURE_SLACK_MS = 24 * 60 * 60 * 1000;
/** The log starts with the B4 decision; an older date is a typo. */
const EARLIEST_TESTED_AT_MS = Date.parse('2026-01-01T00:00:00.000Z');
const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** One row as the admin reads it. Who is a name, never an admin id. */
export type TrackingTestOrderView = {
  id: string;
  tested_at: string;
  platform: TrackingTestOrderPlatform;
  app_version: string;
  device?: string;
  shop_name: string;
  offer_id?: number;
  order_number?: string;
  result: TrackingTestOrderResult;
  conversion_id?: string;
  note?: string;
  recorded_by: string;
  result_updated_at?: string;
  result_updated_by?: string;
};

function trimmed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text === '' ? undefined : text;
}

function isoOf(value: unknown): string | undefined {
  return value instanceof Date && !Number.isNaN(value.getTime())
    ? value.toISOString()
    : undefined;
}

function testedAtOf(raw: unknown, now: Date): Date {
  const at = typeof raw === 'string' ? new Date(raw) : new Date(Number.NaN);
  const ms = at.getTime();
  if (
    Number.isNaN(ms) ||
    ms < EARLIEST_TESTED_AT_MS ||
    ms > now.getTime() + FUTURE_SLACK_MS
  ) {
    throw new BadRequestException({
      message:
        'Enter when the test purchase was made: a date from 2026 on, and not in the future.',
    });
  }
  return at;
}

export function toTrackingTestOrderView(
  row: Record<string, unknown>,
): TrackingTestOrderView {
  const device = trimmed(row.device);
  const orderNumber = trimmed(row.order_number);
  const conversionId = trimmed(row.conversion_id);
  const note = trimmed(row.note);
  const updatedAt = isoOf(row.result_updated_at);
  const updatedBy = trimmed(row.result_updated_by_label);
  return {
    id: String(row._id),
    tested_at: isoOf(row.tested_at) ?? '',
    platform: row.platform as TrackingTestOrderPlatform,
    app_version: String(row.app_version ?? ''),
    ...(device ? { device } : {}),
    shop_name: String(row.shop_name ?? ''),
    ...(typeof row.offer_id === 'number' ? { offer_id: row.offer_id } : {}),
    ...(orderNumber ? { order_number: orderNumber } : {}),
    result: row.result as TrackingTestOrderResult,
    ...(conversionId ? { conversion_id: conversionId } : {}),
    ...(note ? { note } : {}),
    recorded_by: String(row.recorded_by_label ?? ''),
    ...(updatedAt ? { result_updated_at: updatedAt } : {}),
    ...(updatedBy ? { result_updated_by: updatedBy } : {}),
  };
}

/**
 * #3133 B4: the admin test-order log. Staff bookkeeping: it reads and writes
 * only `tracking_test_orders`, never an order, a notice or an alert.
 */
@Injectable()
export class TrackingTestOrdersService {
  constructor(private readonly trackingTestOrders: TrackingTestOrdersPort) {}

  async list(limitRaw?: number): Promise<TrackingTestOrderView[]> {
    const limit =
      typeof limitRaw === 'number' &&
      Number.isSafeInteger(limitRaw) &&
      limitRaw > 0
        ? Math.min(limitRaw, TRACKING_TEST_ORDERS_MAX_LIMIT)
        : TRACKING_TEST_ORDERS_DEFAULT_LIMIT;
    const rows = (await this.trackingTestOrders.list(
      limit,
    )) as unknown as Record<string, unknown>[];
    return rows.map(toTrackingTestOrderView);
  }

  async record(
    input: CreateTrackingTestOrderDto,
    actor: AdminActor,
    now: Date = new Date(),
  ): Promise<TrackingTestOrderView> {
    const testedAt = testedAtOf(input.tested_at, now);
    const shopName = trimmed(input.shop_name);
    const appVersion = trimmed(input.app_version);
    if (!shopName || !appVersion) {
      throw new BadRequestException({
        message: 'Enter the app version and the shop of the test purchase.',
      });
    }
    const doc: Record<string, unknown> = {
      tested_at: testedAt,
      platform: input.platform,
      app_version: appVersion,
      shop_name: shopName,
      result: input.result ?? 'waiting',
    };
    for (const field of [
      'device',
      'order_number',
      'conversion_id',
      'note',
    ] as const) {
      const value = trimmed(input[field]);
      if (value) doc[field] = value;
    }
    if (input.offer_id !== undefined) doc.offer_id = input.offer_id;
    doc.recorded_by_id = actor.id;
    doc.recorded_by_label = actor.label;
    const created = await this.trackingTestOrders.record(doc);
    return toTrackingTestOrderView(
      created as unknown as Record<string, unknown>,
    );
  }

  async updateResult(
    id: string,
    input: UpdateTrackingTestOrderResultDto,
    actor: AdminActor,
    now: Date = new Date(),
  ): Promise<TrackingTestOrderView> {
    if (!OBJECT_ID_HEX.test(String(id))) {
      throw new BadRequestException({
        message: 'That test order id is not valid.',
      });
    }
    if (!TRACKING_TEST_ORDER_RESULTS.includes(input.result)) {
      throw new BadRequestException({
        message: 'Choose Waiting, Tracked or Not tracked.',
      });
    }
    const updated = (await this.trackingTestOrders.updateResult(id, {
      result: input.result,
      updatedAt: now,
      updatedById: actor.id,
      updatedByLabel: actor.label,
      // A null clears the partner record link; an absent key leaves it as it is.
      conversionId:
        input.conversion_id === null ? null : trimmed(input.conversion_id),
      note: trimmed(input.note),
    })) as unknown as Record<string, unknown> | null;
    if (!updated) {
      throw new NotFoundException({
        message: 'That test order was not found.',
      });
    }
    return toTrackingTestOrderView(updated);
  }
}
