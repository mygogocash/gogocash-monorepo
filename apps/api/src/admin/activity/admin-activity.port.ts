import type { ClientSession } from 'mongoose';

import type { AdminV2ActivityVia } from '@gogocash/contracts';

import type { TransactionToken } from 'src/data-access/transaction.port';

import type { AdminActivityActorType } from './schemas/admin-activity-event.schema';

/**
 * AdminActivityPort: the data-access port of the admin audit log (#6402
 * Part 3). `AdminActivityService` reaches the store only through it, and
 * `MongoAdminActivityAdapter` is the MongoDB side. Every adapter runs
 * `admin-activity.port.contract.ts`.
 *
 * Every method is a call the service sent before the move, call for call:
 * three inserts (a change, an access-log read, a change that must land with
 * its caller's transaction) and seven reads (a page of the log and its
 * count, the export and its count, one entity's history and its count, and
 * the actor labels of a set of entities).
 *
 * Rows cross as stored: the record's id in `_id` as the store keeps it, a
 * field the stored row lacks is absent, and every other value is the stored
 * one. An insert may store an empty `metadata` as no metadata (MongoDB's
 * model drops an empty object); readers take the two alike. No method
 * redacts, formats or validates; the service does.
 *
 * A store failure rejects: no method answers an empty list or a zero for a
 * database that is down, and no insert reports success for a row the store
 * refused. No method logs.
 */

/** A change row, as `append` and `appendRequired` write it. */
export type AdminActivityChangeRow = {
  occurred_at: Date;
  actor_type: AdminActivityActorType;
  actor_id?: string;
  actor_label?: string;
  action: string;
  entity_type: string;
  entity_id?: string;
  summary: string;
  metadata: Record<string, unknown>;
};

/**
 * An access-log row, as `appendRead` writes it: always an admin's read,
 * with the time the store may drop it after (`expire_at`).
 */
export type AdminActivityReadRow = {
  occurred_at: Date;
  actor_type: 'admin';
  actor_id: string;
  actor_label: string;
  action: string;
  entity_type: string;
  entity_id?: string;
  summary: string;
  metadata: Record<string, unknown>;
  access_kind: 'read';
  expire_at: Date;
  via?: AdminV2ActivityVia;
};

/**
 * What a page of the log, its count and the export keep. Every condition
 * given must hold; an absent one keeps every row.
 */
export type AdminActivityFilter = {
  /** The row's `actor_id` is this. */
  actorId?: string;
  /** The row's `action` is this. */
  action?: string;
  /** The row's `entity_type` is this. Not applied when `brandId` is given. */
  entityType?: string;
  /**
   * The row is about this entity: its `entity_id` is this, or its
   * `metadata.subject_ids` holds it. Not applied when `brandId` is given.
   */
  entityId?: string;
  /**
   * The row is about this brand or one of its programmes: a `brand` row
   * whose `entity_id` is this, or a row whose `metadata.brand_id` is this or
   * whose `metadata.subject_ids` holds it.
   */
  brandId?: string;
  /**
   * The row's `summary`, `actor_label` or `action` contains this text. Case
   * is ignored and every character matches itself.
   */
  search?: string;
  /** False leaves out access-log rows (`access_kind` is `read`). */
  includeReads: boolean;
  /** The row's `occurred_at` is at or after this. */
  from?: Date;
  /** The row's `occurred_at` is at or before this. */
  to?: Date;
  /**
   * The row's `metadata.market` is one of these. Absent for head office,
   * which sees every row, those with no market included. An empty list
   * matches no row.
   */
  markets?: readonly string[];
};

/** One entity's change history: its type, its id and the actions kept. */
export type AdminActivityEntityHistoryQuery = {
  entityType: string;
  entityId: string;
  actions: readonly string[];
};

/** Which rows of a page: the first `skip` rows are passed over. */
export type AdminActivityPage = { skip: number; limit: number };

/**
 * A row as stored: the schema's fields, each absent when the stored row
 * lacks it. The export answers only `_id` and `ADMIN_ACTIVITY_EXPORT_FIELDS`.
 * `metadata` is the stored value: an object, or absent or null on an odd
 * row.
 */
export type AdminActivityStoredRow = {
  _id: unknown;
  occurred_at: Date;
  actor_type: AdminActivityActorType;
  actor_id?: string;
  actor_label?: string;
  action: string;
  entity_type: string;
  entity_id?: string;
  summary: string;
  metadata?: Record<string, unknown> | null;
  access_kind?: 'read' | 'write';
  via?: AdminV2ActivityVia;
  expire_at?: Date;
};

/** An actor-label row: the record's id, and the two fields when stored. */
export type AdminActivityActorLabelRow = {
  _id: unknown;
  entity_id?: string;
  actor_label?: string;
};

/** The fields the export reads, besides the record's id. */
export const ADMIN_ACTIVITY_EXPORT_FIELDS = Object.freeze([
  'occurred_at',
  'actor_type',
  'actor_id',
  'actor_label',
  'action',
  'entity_type',
  'entity_id',
  'summary',
  'metadata',
  'access_kind',
  'via',
] as const);

export abstract class AdminActivityPort {
  /** Stores a change row on its own, committed when the call answers. */
  abstract insertChange(row: AdminActivityChangeRow): Promise<void>;

  /** Stores an access-log row on its own, committed when the call answers. */
  abstract insertRead(row: AdminActivityReadRow): Promise<void>;

  /**
   * Stores a change row that must land with its caller's work.
   *
   * - With `tx`, inside that transaction: a token from `TransactionPort.run`,
   *   or from `mongoTokenFor` on a transaction the caller opened. The row
   *   commits and aborts with it, and no read outside it sees the row first.
   * - With `tx` null, on its own, committed when the call answers.
   *
   * `idleSession` is a bridge for callers that still hand
   * `AdminActivityService.appendRequired` a MongoDB session (#6402 Part 3):
   * with `tx` null, a session the caller holds with no open transaction. The
   * MongoDB adapter sends the insert on it, so the row commits at once under
   * that session. A store with no such session writes as with null.
   */
  abstract insertRequiredChange(
    row: AdminActivityChangeRow,
    tx: TransactionToken | null,
    idleSession?: ClientSession,
  ): Promise<void>;

  /**
   * One page of the rows `filter` keeps, newest `occurred_at` first, every
   * field as stored.
   */
  abstract findEvents(
    filter: AdminActivityFilter,
    page: AdminActivityPage,
  ): Promise<AdminActivityStoredRow[]>;

  /** How many rows `filter` keeps, whatever the page. */
  abstract countEvents(filter: AdminActivityFilter): Promise<number>;

  /**
   * The first `limit` rows `filter` keeps, newest `occurred_at` first, with
   * `_id` and the `ADMIN_ACTIVITY_EXPORT_FIELDS` the row holds.
   */
  abstract findEventsForExport(
    filter: AdminActivityFilter,
    limit: number,
  ): Promise<AdminActivityStoredRow[]>;

  /**
   * One page of an entity's change rows: its type and id, one of the
   * actions, never an access-log read. Newest `occurred_at` first, every
   * field as stored. An empty `actions` list matches no row.
   */
  abstract findEntityHistory(
    query: AdminActivityEntityHistoryQuery,
    page: AdminActivityPage,
  ): Promise<AdminActivityStoredRow[]>;

  /** How many rows `findEntityHistory` keeps for `query`, whatever the page. */
  abstract countEntityHistory(
    query: AdminActivityEntityHistoryQuery,
  ): Promise<number>;

  /**
   * Every row of `action` on an entity of `entityType` whose id is one of
   * `entityIds`, in no promised order, with `_id`, `entity_id` and
   * `actor_label` as stored. An empty `entityIds` list matches no row.
   */
  abstract findActorLabels(query: {
    entityType: string;
    entityIds: readonly string[];
    action: string;
  }): Promise<AdminActivityActorLabelRow[]>;
}
