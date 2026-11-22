import type { TransactionToken } from 'src/data-access/transaction.port';

/**
 * The provisional-score engine's store (#6403 Part 6).
 *
 * Quest, Conversion, Point and Offer belong to other modules. They are
 * injected only in this module's Mongo adapter (the accesstrade shape,
 * #6402 question 2 option A). Member existence stays on UserReadPort.
 * The point-gap lease stays on the application clock: the port runs the
 * same findOneAndUpdate / updateOne the scanner runs today, and a
 * duplicate key comes back as `null` so the scanner never reads 11000.
 */
export abstract class QuestProvisionalScoreEnginePort {
  abstract findQuestById(
    id: unknown,
    tx?: TransactionToken,
  ): Promise<unknown>;

  abstract findConversionById(
    id: unknown,
    tx?: TransactionToken,
  ): Promise<unknown>;

  abstract findState(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown>;

  abstract findPurchasePoints(conversionId: unknown): Promise<unknown[]>;

  abstract findProjection(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown>;

  abstract findEvent(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown>;

  abstract countEvents(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<number>;

  abstract createEvent(
    doc: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<void>;

  abstract updateState(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<{ matchedCount: number }>;

  abstract createState(
    doc: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<void>;

  abstract findStates(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown[]>;

  abstract findOffers(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown[]>;

  abstract findPoints(
    filter: Record<string, unknown>,
    tx?: TransactionToken,
  ): Promise<unknown[]>;

  abstract upsertProjection(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
    tx: TransactionToken,
  ): Promise<unknown>;

  abstract findPointById(
    id: unknown,
    tx?: TransactionToken,
  ): Promise<unknown>;

  abstract findQuests(filter: Record<string, unknown>): Promise<unknown[]>;

  abstract acquirePointGapLease(
    leaseKey: string,
    now: Date,
    ownerToken: string,
    expiresAt: Date,
  ): Promise<Record<string, unknown> | null>;

  abstract renewPointGapLease(
    leaseKey: string,
    ownerToken: string,
    expiresAt: Date,
  ): Promise<{ matchedCount: number }>;

  abstract scanPointGap(
    filter: Record<string, unknown>,
    limit: number,
  ): Promise<unknown[]>;

  abstract updatePointGapLease(
    filter: Record<string, unknown>,
    update: Record<string, unknown>,
  ): Promise<unknown>;
}

/**
 * The Nest argument is the port. A positional `new Service(model, ...)`
 * passes models or empty stand-ins, which do not speak the port.
 */
export function isEnginePort(value: unknown): boolean {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.findQuestById === 'function' &&
    typeof candidate.acquirePointGapLease === 'function'
  );
}
