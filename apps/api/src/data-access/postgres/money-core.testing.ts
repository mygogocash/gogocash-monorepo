import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Pool } from 'pg';

import { runMigrations } from './migration-runner';

/**
 * Test helpers for the money core tables (#6409, Neon S2.2), shared by the
 * unique-key, amount and drift specs: a fresh build of every migration, the
 * tables, one valid row per table, a plain INSERT, and a reader for
 * docs/migration/postgres-core-mapping.md.
 */

/**
 * Builds the whole schema in the empty `schema` the way a deploy does: the
 * migration runner (#6408 PR C) applies every file in order, each in its own
 * transaction with its record row, and refuses a bad file name or a gap.
 */
export async function applyAllMigrations(
  pool: Pick<Pool, 'connect'>,
  schema: string,
): Promise<void> {
  const report = await runMigrations(pool, schema, { apply: true });
  if (report.appliedNow.length === 0) {
    throw new Error('the migration runner applied no file');
  }
}

/** The tables of the money core, in the order a copy would fill them. */
export const MONEY_CORE_TABLES = [
  'users',
  'user_mycashback_links',
  'conversions',
  'withdraws',
  'wallet_adjustments',
  'payout_records',
  'withdraw_methods',
  'scheduled_rewards',
  'reward_key_refusals',
  'reward_key_releases',
  'withdraw_fee_coupons',
  'withdraw_fee_coupon_redemptions',
  'gogopass_benefit_redemptions',
] as const;

export type MoneyCoreTable = (typeof MONEY_CORE_TABLES)[number];

export type Row = Record<string, unknown>;

/** A new ObjectId in the 24 character hex form the tables store. */
export const oid = (): string => randomBytes(12).toString('hex');

/** A conversion id no other row of the run uses. */
let lastConversionId = 1_000_000;
const nextConversionId = (): number => (lastConversionId += 1);

const AT = '2026-11-17T00:00:00.000Z';

/**
 * One valid row per table: the id and every NOT NULL column, nothing else.
 * Amounts are decimal strings, so nothing passes through a binary number.
 */
export const NEW_ROW: Record<MoneyCoreTable, (overrides?: Row) => Row> = {
  users: (overrides = {}) => ({
    id: oid(),
    id_firebase: `firebase-${oid()}`,
    ...overrides,
  }),
  user_mycashback_links: (overrides = {}) => ({
    user_id: oid(),
    array_index: 0,
    mycashback_id: oid(),
    ...overrides,
  }),
  conversions: (overrides = {}) => ({
    id: oid(),
    conversion_id: nextConversionId(),
    offer_id: 101,
    offer_name: 'An offer',
    merchant_id: 202,
    conversion_status: 'pending',
    datetime_conversion: AT,
    currency: 'THB',
    sale_amount: '100',
    payout: '5',
    ...overrides,
  }),
  withdraws: (overrides = {}) => ({
    id: oid(),
    amount_total: '10',
    amount_net: '9',
    percent_fee: '10',
    status: 'pending',
    method: 'bank',
    user_id: oid(),
    conversion_id: [],
    currency: 'THB',
    ...overrides,
  }),
  wallet_adjustments: (overrides = {}) => ({
    id: oid(),
    user_id: oid(),
    type: 'credit',
    amount: '1',
    reason: 'a reason',
    admin_id: 'admin-1',
    admin_name: 'Admin',
    idempotency_key: `key-${oid()}`,
    idempotency_effect_hash: 'effect',
    ...overrides,
  }),
  payout_records: (overrides = {}) => ({
    id: oid(),
    record_type: 'payout_point_cash',
    kind: 'create_reward',
    user_id: oid(),
    amount: '1',
    currency: 'THB',
    status: 'approved',
    occurred_at: AT,
    origin_collection: 'conversions',
    origin_id: oid(),
    first_synced_at: AT,
    last_synced_at: AT,
    ...overrides,
  }),
  withdraw_methods: (overrides = {}) => ({
    id: oid(),
    account_no: `account-${oid()}`,
    account_name: 'A name',
    bank_name: 'A bank',
    bank_code: '004',
    user_id: oid(),
    ...overrides,
  }),
  scheduled_rewards: (overrides = {}) => ({
    id: oid(),
    user_id: oid(),
    idempotency_key: `key-${oid()}`,
    idempotency_effect_hash: 'effect',
    reward_kind: 'giveaway',
    reason: 'a reason',
    amount_minor: '100',
    currency: 'THB',
    pay_at: AT,
    status: 'scheduled',
    admin_id: 'admin-1',
    admin_name: 'Admin',
    attempts: 0,
    ...overrides,
  }),
  reward_key_refusals: (overrides = {}) => ({
    id: oid(),
    idempotency_key: `key-${oid()}`,
    user_id: oid(),
    actor_id: 'admin-1',
    actor_label: 'Admin',
    code: 'over_cap',
    source: 'single',
    created_at: AT,
    ...overrides,
  }),
  reward_key_releases: (overrides = {}) => ({
    id: oid(),
    idempotency_key: `key-${oid()}`,
    user_id: oid(),
    refusal_code: 'over_cap',
    asked_by_id: 'admin-1',
    asked_by: 'Admin',
    released_by_id: 'admin-2',
    released_by: 'Approver',
    reason: 'a reason',
    released_at: AT,
    ...overrides,
  }),
  withdraw_fee_coupons: (overrides = {}) => ({
    id: oid(),
    code: `CODE${oid().toUpperCase()}`,
    name: 'A coupon',
    discount_mode: 'fixed',
    discount_value: '5',
    currency: 'THB',
    start_at: AT,
    end_at: AT,
    quantity_used: 0,
    usage_per_user: 1,
    ...overrides,
  }),
  withdraw_fee_coupon_redemptions: (overrides = {}) => ({
    id: oid(),
    coupon_id: oid(),
    user_id: oid(),
    withdraw_id: oid(),
    code_snapshot: 'CODE',
    base_fee: '20',
    discount_amount: '5',
    final_fee: '15',
    ...overrides,
  }),
  gogopass_benefit_redemptions: (overrides = {}) => ({
    id: oid(),
    user_id: oid(),
    membership_id: oid(),
    withdraw_id: oid(),
    benefit_key: 'withdraw_fee_waiver_v1',
    period_start: AT,
    period_end: AT,
    slot: 1,
    base_fee: '20',
    discount_amount: '20',
    final_fee: '0',
    policy_version: 'gogopass-v1',
    ...overrides,
  }),
};

const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;

function quoted(name: string): string {
  if (!IDENTIFIER.test(name)) throw new Error(`not an identifier: ${name}`);
  return `"${name}"`;
}

/** Inserts one row with bound values; the caller's pool reports any refusal. */
export async function insertRow(
  pool: Pick<Pool, 'query'>,
  schema: string,
  table: MoneyCoreTable,
  row: Row,
): Promise<void> {
  const columns = Object.keys(row);
  await pool.query(
    `INSERT INTO ${quoted(schema)}.${quoted(table)}
       (${columns.map(quoted).join(', ')})
     VALUES (${columns.map((_, index) => `$${index + 1}`).join(', ')})`,
    columns.map((column) => row[column]),
  );
}

/** One row of the field tables in docs/migration/postgres-core-mapping.md. */
interface MappingRow {
  /** The MongoDB collection of the section the row is in. */
  collection: string;
  /** The MongoDB path, or `-` for a column with no MongoDB field. */
  field: string;
  /** The Postgres table, or `-` when the field is not stored. */
  table: string;
  column: string;
  type: string;
  nullable: string;
  /** Unique keys the column is part of, by Postgres index name. */
  keys: string[];
}

/** One row of the unique-key list in the same document. */
interface MappingKey {
  name: string;
  collection: string;
  table: string;
}

const MAPPING_DOC = path.resolve(
  __dirname,
  '../../../../../docs/migration/postgres-core-mapping.md',
);

const cell = (text: string): string => text.trim().replace(/^`|`$/g, '');

function tableCells(line: string): string[] {
  return line
    .trim()
    .replace(/^\||\|$/g, '')
    .split('|')
    .map((part) => part.trim());
}

/**
 * Reads the two lists of the mapping document: every field row (in the
 * `## Field mapping` part, one `### <collection>` heading per collection) and
 * every unique key (in the `## Unique keys` part).
 */
export function readCoreMapping(file = MAPPING_DOC): {
  rows: MappingRow[];
  keys: MappingKey[];
} {
  const rows: MappingRow[] = [];
  const keys: MappingKey[] = [];
  let part = '';
  let collection = '';
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (line.startsWith('## ')) {
      part = line.slice(3).trim();
      collection = '';
      continue;
    }
    if (line.startsWith('### ')) {
      collection = cell(line.slice(4));
      continue;
    }
    if (!line.startsWith('| `') && !line.startsWith('| -')) continue;
    if (line.startsWith('| ---')) continue;
    const cells = tableCells(line);
    if (part === 'Field mapping' && collection !== '') {
      rows.push({
        collection,
        field: cell(cells[0]),
        table: cell(cells[1]),
        column: cell(cells[2]),
        type: cell(cells[3]),
        nullable: cells[4],
        keys:
          cells[5] === '-'
            ? []
            : cells[5]
                .split(',')
                .map((key) => cell(key.replace(/\(.*\)/, '')))
                .filter((key) => key !== ''),
      });
    }
    if (part === 'Unique keys') {
      keys.push({
        name: cell(cells[0]),
        collection: cell(cells[1]),
        table: cell(cells[4]),
      });
    }
  }
  return { rows, keys };
}
