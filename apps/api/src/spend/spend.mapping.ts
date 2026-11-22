import { Types } from 'mongoose';

import type {
  NewSpendTx,
  SpendCategoryRow,
  SpendTxRow,
  SpendWalletRow,
} from './spend.port';

const OBJECT_ID_HEX = /^[a-f0-9]{24}$/i;

/** Every id crossing `SpendPort` is 24 lower-case hex characters. */
export function assertSpendIdHex(value: string, label: string): void {
  if (!OBJECT_ID_HEX.test(value)) {
    throw new TypeError(`${label} must be 24 hex characters`);
  }
}

export function spendIdToObjectId(hex: string): Types.ObjectId {
  assertSpendIdHex(hex, 'id');
  return new Types.ObjectId(hex);
}

function idFieldToHex(value: unknown): string {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (
    typeof value === 'object' &&
    value !== null &&
    '_bsontype' in value &&
    (value as { _bsontype?: string })._bsontype === 'ObjectID'
  ) {
    return new Types.ObjectId(String(value)).toHexString();
  }
  if (typeof value === 'string' && OBJECT_ID_HEX.test(value)) {
    return value.toLowerCase();
  }
  throw new TypeError('expected a store id');
}

export function mapSpendCategoryRow(
  doc: Record<string, unknown>,
): SpendCategoryRow {
  return {
    _id: idFieldToHex(doc._id),
    name: String(doc.name ?? ''),
    type: doc.type as 'expense' | 'income',
    emoji: doc.emoji === undefined ? undefined : String(doc.emoji),
    hue: doc.hue === undefined ? undefined : String(doc.hue),
  };
}

export function mapSpendWalletRow(
  doc: Record<string, unknown>,
): SpendWalletRow {
  return {
    _id: idFieldToHex(doc._id),
    name: String(doc.name ?? ''),
  };
}

export function mapSpendTxRow(doc: Record<string, unknown>): SpendTxRow {
  return {
    _id: idFieldToHex(doc._id),
    user_id: idFieldToHex(doc.user_id),
    wallet_id: idFieldToHex(doc.wallet_id),
    category_id: idFieldToHex(doc.category_id),
    type: doc.type as SpendTxRow['type'],
    amount_minor: Number(doc.amount_minor),
    occurred_on: String(doc.occurred_on ?? ''),
    note: doc.note === undefined ? undefined : String(doc.note),
    merchant: doc.merchant === undefined ? undefined : String(doc.merchant),
    tags: Array.isArray(doc.tags) ? doc.tags.map(String) : undefined,
    source: doc.source === undefined ? undefined : String(doc.source),
    import_id:
      doc.import_id === undefined
        ? undefined
        : doc.import_id === null
          ? null
          : idFieldToHex(doc.import_id),
    category: doc.category === undefined ? undefined : String(doc.category),
    fingerprint:
      doc.fingerprint === undefined ? undefined : String(doc.fingerprint),
    external_ref:
      doc.external_ref === undefined ? undefined : String(doc.external_ref),
  };
}

export function newSpendTxToDocument(row: NewSpendTx): Record<string, unknown> {
  return {
    user_id: spendIdToObjectId(row.user_id),
    wallet_id: spendIdToObjectId(row.wallet_id),
    category_id: spendIdToObjectId(row.category_id),
    type: row.type,
    amount_minor: row.amount_minor,
    occurred_on: row.occurred_on,
    note: row.note,
    merchant: row.merchant,
    tags: row.tags,
    source: row.source,
    import_id: row.import_id,
    external_ref: row.external_ref,
    fingerprint: row.fingerprint,
  };
}

/** `$set` from the service may carry hex category ids. */
export function spendTxUpdateSet(
  set: Record<string, unknown>,
): Record<string, unknown> {
  const out = { ...set };
  if (
    typeof out.category_id === 'string' &&
    OBJECT_ID_HEX.test(out.category_id)
  ) {
    out.category_id = spendIdToObjectId(out.category_id);
  }
  return out;
}

/** Fails when an adapter returns a BSON ObjectId through the port. */
export function assertSpendPortPlainIds(
  row: Record<string, unknown> | null | undefined,
): void {
  if (!row) return;
  for (const [key, value] of Object.entries(row)) {
    if (value instanceof Types.ObjectId) {
      throw new Error(
        `SpendPort row field ${key} must be hex text, not ObjectId`,
      );
    }
  }
}
