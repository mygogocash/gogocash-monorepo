import type { TransactionToken } from 'src/data-access/transaction.port';
import type { LinkedBrandNames } from 'src/offer/customer-offer-names';

/**
 * Quest-task award reads and writes (#6403 Part 9a). The progress service
 * reaches MongoDB only through this port. A token's calls run in that
 * transaction. `null` is the call with no session: the adapter still passes
 * `{ session: undefined }` where today's call always passed `{ session }`.
 */
export type AwardTx = TransactionToken | null;

export abstract class QuestTaskAwardsPort {
  abstract ingestionFindOne(
    filter: unknown,
    tx: AwardTx,
  ): Promise<{
    status?: string;
    outcome?: Record<string, unknown>;
    _id?: unknown;
  } | null>;

  abstract ingestionCreate(doc: unknown, tx: AwardTx): Promise<void>;

  abstract ingestionUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
  ): Promise<void>;

  abstract questFind(filter: unknown, tx: AwardTx): Promise<unknown[]>;

  abstract questUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
  ): Promise<{ matchedCount?: number }>;

  abstract questFindById(id: unknown, tx: AwardTx): Promise<unknown>;

  abstract questLeanById(id: unknown): Promise<unknown>;

  abstract customerQuests(filter: unknown): Promise<unknown[]>;

  abstract userFindById(
    id: unknown,
    projection: unknown,
    tx: AwardTx,
    lean: boolean,
  ): Promise<unknown>;

  abstract userFindLean(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<unknown[]>;

  abstract userUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
  ): Promise<{ matchedCount?: number }>;

  abstract refuseMerged(id: unknown, tx: AwardTx): Promise<void>;

  abstract mergeLinkLoader(tx: AwardTx): (id: unknown) => Promise<unknown>;

  abstract progressFindOne(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<unknown>;

  abstract progressFind(filter: unknown): Promise<unknown[]>;

  abstract progressFindLean(filter: unknown): Promise<unknown[]>;

  abstract progressUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert: boolean,
  ): Promise<unknown>;

  abstract progressCount(filter: unknown, tx: AwardTx): Promise<number>;

  abstract progressDistinct(
    field: string,
    filter: unknown,
    tx: AwardTx,
  ): Promise<unknown[]>;

  abstract membershipFindOne(
    filter: unknown,
    tx: AwardTx,
    absent: 'empty' | 'undefined',
  ): Promise<unknown>;

  abstract conversionFindOne(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<unknown>;

  abstract conversionUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert: boolean,
  ): Promise<{ matchedCount?: number; upsertedCount?: number }>;

  abstract conversionCount(filter: unknown, tx: AwardTx): Promise<number>;

  abstract contributionFindOne(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<unknown>;

  abstract contributionCreate(doc: unknown, tx: AwardTx): Promise<void>;

  abstract pointUpdateOne(
    filter: unknown,
    update: unknown,
    tx: AwardTx,
    upsert: boolean,
  ): Promise<unknown>;

  abstract pointFindOne(
    filter: unknown,
    projection: unknown,
    tx: AwardTx,
  ): Promise<{ point?: unknown } | null>;

  abstract reverseAdDouble(awardIdentity: string, tx: AwardTx): Promise<void>;

  /**
   * Approved claims for this friend, or `null` when this module has no claim
   * model (no query is sent).
   */
  abstract approvedClaims(
    friendId: unknown,
    tx: AwardTx,
  ): Promise<unknown[] | null>;

  abstract brandNames(offers: unknown[]): Promise<LinkedBrandNames>;
}
