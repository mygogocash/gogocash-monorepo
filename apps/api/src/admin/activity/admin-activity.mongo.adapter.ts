import { Injectable, type Provider } from '@nestjs/common';
import { getModelToken, InjectModel } from '@nestjs/mongoose';
import type { ClientSession, Model } from 'mongoose';
import type { Pool } from 'pg';

import { escapeRegexLiteral } from 'src/common/escape-regex';
import { resolveDataStoreConfig } from 'src/config/data-store.config';
import { POSTGRES_POOL } from 'src/data-access/data-access.module';
import { mongoSessionOf } from 'src/data-access/transaction.mongo.adapter';
import { POSTGRES_POOL_MISSING_MESSAGE } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import {
  ADMIN_ACTIVITY_EXPORT_FIELDS,
  AdminActivityPort,
  type AdminActivityActorLabelRow,
  type AdminActivityChangeRow,
  type AdminActivityEntityHistoryQuery,
  type AdminActivityFilter,
  type AdminActivityPage,
  type AdminActivityReadRow,
  type AdminActivityStoredRow,
} from './admin-activity.port';
import { PostgresAdminActivityAdapter } from './admin-activity.postgres.adapter';
import { AdminActivityEvent } from './schemas/admin-activity-event.schema';

/**
 * `AdminActivityPort` on MongoDB (#6402 Part 3): the `admin_activity_events`
 * collection through its Mongoose model. Every method sends the query
 * `AdminActivityService` sent before the move, call for call: the same
 * filter with its keys in the same order, the same sort, skip, limit and
 * projection, and `lean` rows. The recorded specs pin the wire text.
 *
 * The collection has no unique index but `_id`, so no insert meets a
 * duplicate key: every store error propagates unchanged.
 */
@Injectable()
export class MongoAdminActivityAdapter extends AdminActivityPort {
  constructor(
    @InjectModel(AdminActivityEvent.name)
    private readonly events: Model<AdminActivityEvent>,
  ) {
    super();
  }

  async insertChange(row: AdminActivityChangeRow): Promise<void> {
    await this.events.create(row);
  }

  async insertRead(row: AdminActivityReadRow): Promise<void> {
    await this.events.create(row);
  }

  async insertRequiredChange(
    row: AdminActivityChangeRow,
    tx: TransactionToken | null,
    idleSession?: ClientSession,
  ): Promise<void> {
    // The array form: the one `create` that sends the insert on `session`.
    await this.events.create([row], {
      session: tx ? mongoSessionOf(tx) : idleSession,
    });
  }

  async findEvents(
    filter: AdminActivityFilter,
    page: AdminActivityPage,
  ): Promise<AdminActivityStoredRow[]> {
    return (await this.events
      .find(eventsFilter(filter))
      .sort({ occurred_at: -1 })
      .skip(page.skip)
      .limit(page.limit)
      .lean()
      .exec()) as unknown as AdminActivityStoredRow[];
  }

  async countEvents(filter: AdminActivityFilter): Promise<number> {
    return this.events.countDocuments(eventsFilter(filter)).exec();
  }

  async findEventsForExport(
    filter: AdminActivityFilter,
    limit: number,
  ): Promise<AdminActivityStoredRow[]> {
    return (await this.events
      .find(eventsFilter(filter))
      .select(ADMIN_ACTIVITY_EXPORT_FIELDS.join(' '))
      .sort({ occurred_at: -1 })
      .limit(limit)
      .lean()
      .exec()) as unknown as AdminActivityStoredRow[];
  }

  async findEntityHistory(
    query: AdminActivityEntityHistoryQuery,
    page: AdminActivityPage,
  ): Promise<AdminActivityStoredRow[]> {
    return (await this.events
      .find(historyFilter(query))
      .sort({ occurred_at: -1 })
      .skip(page.skip)
      .limit(page.limit)
      .lean()
      .exec()) as unknown as AdminActivityStoredRow[];
  }

  async countEntityHistory(
    query: AdminActivityEntityHistoryQuery,
  ): Promise<number> {
    return this.events.countDocuments(historyFilter(query)).exec();
  }

  async findActorLabels(query: {
    entityType: string;
    entityIds: readonly string[];
    action: string;
  }): Promise<AdminActivityActorLabelRow[]> {
    return (await this.events
      .find({
        entity_type: query.entityType,
        entity_id: { $in: [...query.entityIds] },
        action: query.action,
      })
      .select('entity_id actor_label')
      .lean()
      .exec()) as AdminActivityActorLabelRow[];
  }
}

/**
 * The filter of a page of the log, its count and the export, with its keys
 * in the order the service built them before the move: the plain fields,
 * the read exclusion, the time range, the entity or brand `$or` and the
 * search `$or` (merged when one, `$and` when both), then the markets.
 */
function eventsFilter(given: AdminActivityFilter): Record<string, unknown> {
  const filter: Record<string, unknown> = {};
  if (given.actorId) filter.actor_id = given.actorId;
  if (given.action) filter.action = given.action;
  // A brand is asked for by the brand alone: its entity type is not applied.
  if (given.entityType && !given.brandId) filter.entity_type = given.entityType;
  if (!given.includeReads) filter.access_kind = { $ne: 'read' };

  const occurredRange: Record<string, Date> = {};
  if (given.from) occurredRange.$gte = given.from;
  if (given.to) occurredRange.$lte = given.to;
  if (Object.keys(occurredRange).length > 0) {
    filter.occurred_at = occurredRange;
  }

  const extra: Record<string, unknown>[] = [];
  if (given.brandId) {
    extra.push({
      $or: [
        { entity_type: 'brand', entity_id: given.brandId },
        { 'metadata.brand_id': given.brandId },
        { 'metadata.subject_ids': given.brandId },
      ],
    });
  } else if (given.entityId) {
    extra.push({
      $or: [
        { entity_id: given.entityId },
        { 'metadata.subject_ids': given.entityId },
      ],
    });
  }
  if (given.search) {
    const q = escapeRegexLiteral(given.search);
    extra.push({
      $or: [
        { summary: { $regex: q, $options: 'i' } },
        { actor_label: { $regex: q, $options: 'i' } },
        { action: { $regex: q, $options: 'i' } },
      ],
    });
  }
  if (extra.length === 1) {
    Object.assign(filter, extra[0]);
  } else if (extra.length > 1) {
    filter.$and = extra;
  }
  if (given.markets !== undefined) {
    filter['metadata.market'] = { $in: [...given.markets] };
  }
  return filter;
}

/** One entity's change history: never an access-log read. */
function historyFilter(
  query: AdminActivityEntityHistoryQuery,
): Record<string, unknown> {
  return {
    entity_type: query.entityType,
    entity_id: query.entityId,
    action: { $in: [...query.actions] },
    access_kind: { $ne: 'read' },
  };
}

export const ADMIN_ACTIVITY_PORT_PROVIDER: Provider = {
  provide: AdminActivityPort,
  useFactory: (
    pool?: Pool | null,
    eventsModel?: Model<AdminActivityEvent>,
  ): AdminActivityPort => {
    if (resolveDataStoreConfig(process.env).store === 'postgres') {
      if (!pool) throw new Error(POSTGRES_POOL_MISSING_MESSAGE);
      return new PostgresAdminActivityAdapter(pool);
    }
    if (!eventsModel) {
      throw new Error(
        'AdminActivityEvent model is missing for AdminActivityPort',
      );
    }
    return new MongoAdminActivityAdapter(eventsModel);
  },
  inject: [
    { token: POSTGRES_POOL, optional: true },
    { token: getModelToken(AdminActivityEvent.name), optional: true },
  ],
};
