import type { Pool } from 'pg';

import {
  postgresTestSkipReason,
  startTestPostgres,
  type TestPostgres,
} from 'src/test-support/local-postgres';

import {
  applyAllMigrations,
  insertRow,
  MONEY_CORE_TABLES,
  NEW_ROW,
  oid,
  type MoneyCoreTable,
  type Row,
} from './money-core.testing';

/**
 * #6409 (Neon S2.2): every unique key the money code relies on, on a real
 * PostgreSQL 18, built from every migration file on an empty schema.
 *
 * The list is the production index list of 15 Nov 2026 (#6348,
 * docs/migration/stage-0-evidence.md) together with every unique index the
 * Mongoose schemas declare (docs/migration/postgres-core-mapping.md has each
 * key with its source). For each key:
 * - a second row with the same key is refused with SQLSTATE 23505, by that
 *   key's own index (the name is checked, so another key refusing the row
 *   does not count);
 * - for each condition of a partial or sparse key, two rows that differ from
 *   the refused pair only in failing that condition are both kept (the decoy);
 * - for each column of a key with more than one, two rows that differ only in
 *   that column are both kept.
 *
 * A MongoDB unique index treats a missing field as null, and two nulls as
 * equal. Every key here is NULLS NOT DISTINCT for that reason, and its WHERE
 * is the partial filter (or, for a sparse key, "the field is present"). So
 * each condition can be seen by a decoy, and a widened one is a failing test.
 */
const skipReason = postgresTestSkipReason();
if (process.env.GOGOCASH_TEST_PG === '1' && skipReason !== null) {
  throw new Error(skipReason);
}
const describeLive = skipReason === null ? describe : describe.skip;
if (skipReason !== null) {
  console.warn(`[money unique keys] skipped: ${skipReason}`);
}

/** A row to insert, and its table. */
interface Put {
  table: MoneyCoreTable;
  row: Row;
}

interface Pair {
  why: string;
  /** Inserted first, each must be kept (the members of a link, for example). */
  setup?: Put[];
  /** The two rows. The first is always kept. */
  rows: [Put, Put];
}

interface KeyCase {
  /** The MongoDB index name. The Postgres index has the same name. */
  name: string;
  table: MoneyCoreTable;
  /** The second row of each pair must be refused by this key. */
  refused: Pair[];
  /** Both rows of each pair must be kept. */
  kept: Pair[];
}

const put =
  (table: MoneyCoreTable) =>
  (overrides: Row = {}): Put => ({ table, row: NEW_ROW[table](overrides) });

const user = put('users');
const link = put('user_mycashback_links');
const conversion = put('conversions');
const withdraw = put('withdraws');
const adjustment = put('wallet_adjustments');
const payoutRecord = put('payout_records');
const withdrawMethod = put('withdraw_methods');
const scheduled = put('scheduled_rewards');
const refusal = put('reward_key_refusals');
const release = put('reward_key_releases');
const coupon = put('withdraw_fee_coupons');
const redemption = put('withdraw_fee_coupon_redemptions');
const gogopass = put('gogopass_benefit_redemptions');

/** Two rows from one factory, each with its own overrides. */
const two = (
  make: (overrides?: Row) => Put,
  first: Row,
  second: Row = first,
): [Put, Put] => [make(first), make(second)];

/**
 * A sparse key (`mobile_1` and its kind): the field present means indexed,
 * the empty string included (the trap user.schema.ts describes).
 */
function sparseUserKey(name: string, column: string, value: string): KeyCase {
  return {
    name,
    table: 'users',
    refused: [
      { why: 'the same value', rows: two(user, { [column]: value }) },
      {
        why: 'two empty strings: sparse leaves out only a missing field',
        rows: two(user, { [column]: '' }),
      },
    ],
    kept: [
      {
        why: 'two members without the field (sparse)',
        rows: two(user, { [column]: null }),
      },
    ],
  };
}

/** A key with the filter `{ $type: 'string', $gt: '' }` on one users field. */
function nonEmptyUserKey(name: string, column: string, value: string): KeyCase {
  return {
    name,
    table: 'users',
    refused: [{ why: 'the same value', rows: two(user, { [column]: value }) }],
    kept: [
      {
        why: 'two members without the field (outside the filter)',
        rows: two(user, { [column]: null }),
      },
      {
        why: 'two empty strings (outside `$gt: ""`)',
        rows: two(user, { [column]: '' }),
      },
    ],
  };
}

const hash64 = (hex: string): string => `0x${hex.repeat(64 / hex.length)}`;

function cases(): KeyCase[] {
  const member = oid();
  const other = oid();
  const linked = oid();
  return [
    // users
    {
      name: 'id_firebase_1',
      table: 'users',
      refused: [
        {
          why: 'the same Firebase uid',
          rows: two(user, { id_firebase: 'uid-1' }),
        },
      ],
      kept: [],
    },
    sparseUserKey('email_1', 'email', 'member@example.com'),
    sparseUserKey('mobile_1', 'mobile', '+66800000001'),
    sparseUserKey('phone_1', 'phone', '+66800000002'),
    sparseUserKey('wallet_address_1', 'wallet_address', '0xabc'),
    sparseUserKey(
      'uniq_user_verified_phone_e164',
      'verified_phone_e164',
      '+66800000003',
    ),
    nonEmptyUserKey('uniq_user_id_telegram', 'id_telegram', 'telegram-1'),
    nonEmptyUserKey('uniq_user_id_line', 'id_line', 'line-1'),
    nonEmptyUserKey('uniq_user_id_google', 'id_google', 'google-1'),
    nonEmptyUserKey('uniq_user_id_facebook', 'id_facebook', 'facebook-1'),
    nonEmptyUserKey('uniq_user_id_password', 'id_password', 'password-1'),
    nonEmptyUserKey('uniq_user_referral_code', 'referral_code', 'CODE1'),
    nonEmptyUserKey(
      'uniq_user_revenuecat_app_user_id',
      'revenuecat_app_user_id',
      '6f1c2b8a-1d2e-4f3a-8b4c-5d6e7f8a9b0c',
    ),
    {
      name: 'uniq_user_mycashback_linked_id',
      table: 'user_mycashback_links',
      refused: [
        {
          why: 'one MyCashBack account linked to two members',
          setup: [user({ id: member }), user({ id: other })],
          rows: [
            link({ user_id: member, mycashback_id: linked }),
            link({ user_id: other, mycashback_id: linked }),
          ],
        },
        {
          why: 'one member listing it twice (stricter than the multikey index, which allows that)',
          setup: [user({ id: member })],
          rows: [
            link({ user_id: member, array_index: 0, mycashback_id: linked }),
            link({ user_id: member, array_index: 1, mycashback_id: linked }),
          ],
        },
      ],
      kept: [
        {
          why: 'two members with no linked account (outside `mycashback_linked_ids.0` exists)',
          rows: two(user, {}),
        },
      ],
    },

    // conversions
    {
      name: 'conversion_id_1',
      table: 'conversions',
      refused: [
        {
          why: 'the same conversion id',
          rows: two(conversion, { conversion_id: 777 }),
        },
      ],
      kept: [],
    },
    {
      name: 'uniq_conversion_provider_identity',
      table: 'conversions',
      refused: [
        {
          why: 'the same source, account and provider id',
          rows: two(conversion, {
            source: 'optimise',
            provider_account: 'acct',
            provider_conversion_id: 'order-1',
          }),
        },
        {
          why: 'no source on either row: null equals null, as in MongoDB',
          rows: two(conversion, {
            source: null,
            provider_account: 'acct',
            provider_conversion_id: 'order-2',
          }),
        },
        {
          why: 'an empty provider id is a string, so it is keyed',
          rows: two(conversion, {
            source: 'optimise',
            provider_account: 'acct',
            provider_conversion_id: '',
          }),
        },
      ],
      kept: [
        {
          why: 'no provider id (outside `provider_conversion_id: { $type: "string" }`)',
          rows: two(conversion, {
            source: 'optimise',
            provider_account: 'acct',
            provider_conversion_id: null,
          }),
        },
        {
          why: 'no account (outside `provider_account: { $type: "string" }`)',
          rows: two(conversion, {
            source: 'optimise',
            provider_account: null,
            provider_conversion_id: 'order-3',
          }),
        },
        {
          why: 'the same account and id from another source',
          rows: two(
            conversion,
            {
              source: 'optimise',
              provider_account: 'acct',
              provider_conversion_id: 'order-4',
            },
            {
              source: 'accesstrade',
              provider_account: 'acct',
              provider_conversion_id: 'order-4',
            },
          ),
        },
        {
          why: 'the same source and id under another account',
          rows: two(
            conversion,
            {
              source: 'optimise',
              provider_account: 'acct-a',
              provider_conversion_id: 'order-5',
            },
            {
              source: 'optimise',
              provider_account: 'acct-b',
              provider_conversion_id: 'order-5',
            },
          ),
        },
        {
          why: 'the same source and account with another id',
          rows: two(
            conversion,
            {
              source: 'optimise',
              provider_account: 'acct',
              provider_conversion_id: 'order-6',
            },
            {
              source: 'optimise',
              provider_account: 'acct',
              provider_conversion_id: 'order-7',
            },
          ),
        },
      ],
    },
    {
      name: 'uniq_conversion_quest_payout_key',
      table: 'conversions',
      refused: [
        {
          why: 'the same key',
          rows: two(conversion, { quest_payout_key: 'quest-1' }),
        },
      ],
      kept: [
        {
          why: 'no key (outside the filter)',
          rows: two(conversion, { quest_payout_key: null }),
        },
        {
          why: 'two empty keys (outside `$gt: ""`)',
          rows: two(conversion, { quest_payout_key: '' }),
        },
      ],
    },
    {
      name: 'uniq_referral_bonus_payout',
      table: 'conversions',
      refused: [
        {
          why: 'the same key',
          rows: two(conversion, { referral_bonus_payout_key: 'bonus-1' }),
        },
        {
          why: 'two empty keys: the filter is `$type: "string"` with no `$gt`',
          rows: two(conversion, { referral_bonus_payout_key: '' }),
        },
      ],
      kept: [
        {
          why: 'no key (outside `$type: "string"`)',
          rows: two(conversion, { referral_bonus_payout_key: null }),
        },
      ],
    },
    {
      name: 'uniq_conversion_reward_idempotency_key',
      table: 'conversions',
      refused: [
        {
          why: 'the same key',
          rows: two(conversion, { reward_idempotency_key: 'reward-1' }),
        },
      ],
      kept: [
        {
          why: 'no key (outside the filter)',
          rows: two(conversion, { reward_idempotency_key: null }),
        },
        {
          why: 'two empty keys (outside `$gt: ""`)',
          rows: two(conversion, { reward_idempotency_key: '' }),
        },
      ],
    },

    // withdraws
    {
      name: 'uniq_active_withdraw_authorization_per_user',
      table: 'withdraws',
      refused: [
        {
          why: 'two active authorization slots for one member',
          rows: two(withdraw, {
            user_id: member,
            authorization_slot_active: true,
          }),
        },
      ],
      kept: [
        {
          why: 'two inactive slots (outside `authorization_slot_active: true`)',
          rows: two(withdraw, {
            user_id: member,
            authorization_slot_active: false,
          }),
        },
        {
          why: 'two rows with no slot flag (outside the filter)',
          rows: two(withdraw, {
            user_id: member,
            authorization_slot_active: null,
          }),
        },
        {
          why: 'active slots of two members',
          rows: two(
            withdraw,
            { user_id: member, authorization_slot_active: true },
            { user_id: other, authorization_slot_active: true },
          ),
        },
      ],
    },
    {
      name: 'uniq_withdraw_authorization_request',
      table: 'withdraws',
      refused: [
        {
          why: 'the same request hash for one member',
          rows: two(withdraw, {
            user_id: member,
            authorization_request_hash: 'request-1',
          }),
        },
      ],
      kept: [
        {
          why: 'no hash (outside the filter)',
          rows: two(withdraw, {
            user_id: member,
            authorization_request_hash: null,
          }),
        },
        {
          why: 'two empty hashes (outside `$gt: ""`)',
          rows: two(withdraw, {
            user_id: member,
            authorization_request_hash: '',
          }),
        },
        {
          why: 'the same hash for two members',
          rows: two(
            withdraw,
            { user_id: member, authorization_request_hash: 'request-2' },
            { user_id: other, authorization_request_hash: 'request-2' },
          ),
        },
        {
          why: 'two hashes for one member',
          rows: two(
            withdraw,
            { user_id: member, authorization_request_hash: 'request-3' },
            { user_id: member, authorization_request_hash: 'request-4' },
          ),
        },
      ],
    },
    {
      name: 'uniq_withdraw_chain_broadcast_hash',
      table: 'withdraws',
      refused: [
        {
          why: 'the same hash on the same chain',
          rows: two(withdraw, {
            chain_record_chain_id: 42220,
            chain_record_broadcast_hash: hash64('a1'),
          }),
        },
      ],
      kept: [
        {
          why: 'no chain id (outside `chain_record_chain_id: { $type: "number" }`)',
          rows: two(withdraw, {
            chain_record_chain_id: null,
            chain_record_broadcast_hash: hash64('a2'),
          }),
        },
        {
          why: 'two empty hashes (outside `$gt: ""`)',
          rows: two(withdraw, {
            chain_record_chain_id: 42220,
            chain_record_broadcast_hash: '',
          }),
        },
        {
          why: 'no hash (outside the filter)',
          rows: two(withdraw, {
            chain_record_chain_id: 42220,
            chain_record_broadcast_hash: null,
          }),
        },
        {
          why: 'the same hash on two chains',
          rows: two(
            withdraw,
            {
              chain_record_chain_id: 42220,
              chain_record_broadcast_hash: hash64('a3'),
            },
            {
              chain_record_chain_id: 44787,
              chain_record_broadcast_hash: hash64('a3'),
            },
          ),
        },
        {
          why: 'two hashes on one chain',
          rows: two(
            withdraw,
            {
              chain_record_chain_id: 42220,
              chain_record_broadcast_hash: hash64('a4'),
            },
            {
              chain_record_chain_id: 42220,
              chain_record_broadcast_hash: hash64('a5'),
            },
          ),
        },
      ],
    },
    {
      name: 'uniq_withdraw_tx_hash_ci',
      table: 'withdraws',
      refused: [
        {
          why: 'the same hash in other letter case (collation strength 2)',
          rows: two(
            withdraw,
            { tx_hash: hash64('ab') },
            { tx_hash: hash64('AB') },
          ),
        },
        {
          why: 'the same hash',
          rows: two(withdraw, { tx_hash: hash64('cd') }),
        },
      ],
      kept: [
        {
          why: 'two empty hashes (outside `$gt: ""`)',
          rows: two(withdraw, { tx_hash: '' }),
        },
        {
          why: 'no hash (outside the filter)',
          rows: two(withdraw, { tx_hash: null }),
        },
      ],
    },
    {
      name: 'uniq_withdraw_user_idempotency_key',
      table: 'withdraws',
      refused: [
        {
          why: 'one member sending one key twice',
          rows: two(withdraw, {
            user_id: member,
            idempotency_key: 'command-1',
          }),
        },
      ],
      kept: [
        {
          why: 'no key (outside the filter)',
          rows: two(withdraw, { user_id: member, idempotency_key: null }),
        },
        {
          why: 'two empty keys (outside `$gt: ""`)',
          rows: two(withdraw, { user_id: member, idempotency_key: '' }),
        },
        {
          why: 'the same key from two members',
          rows: two(
            withdraw,
            { user_id: member, idempotency_key: 'command-2' },
            { user_id: other, idempotency_key: 'command-2' },
          ),
        },
      ],
    },
    {
      name: 'user_id_1_withdraw_mode_1_status_1',
      table: 'withdraws',
      refused: [
        {
          why: 'two pending manual requests for one member',
          rows: two(withdraw, {
            user_id: member,
            withdraw_mode: 'manual',
            status: 'pending',
          }),
        },
      ],
      kept: [
        {
          why: 'two pending automatic withdrawals (outside `withdraw_mode: "manual"`)',
          rows: two(withdraw, {
            user_id: member,
            withdraw_mode: 'auto',
            status: 'pending',
          }),
        },
        {
          why: 'two pending rows with no mode (outside `withdraw_mode: "manual"`)',
          rows: two(withdraw, {
            user_id: member,
            withdraw_mode: null,
            status: 'pending',
          }),
        },
        {
          why: 'two paid manual requests (outside `status: "pending"`)',
          rows: two(withdraw, {
            user_id: member,
            withdraw_mode: 'manual',
            status: 'paid',
          }),
        },
        {
          why: 'pending manual requests of two members',
          rows: two(
            withdraw,
            { user_id: member, withdraw_mode: 'manual', status: 'pending' },
            { user_id: other, withdraw_mode: 'manual', status: 'pending' },
          ),
        },
      ],
    },

    // wallet_adjustments (MongoDB walletadjustments)
    {
      name: 'uniq_wallet_adjustment_user_command',
      table: 'wallet_adjustments',
      refused: [
        {
          why: 'one member, one key, twice',
          rows: two(adjustment, {
            user_id: member,
            idempotency_key: 'grant-1',
          }),
        },
      ],
      kept: [
        {
          why: 'two empty keys (outside `$gt: ""`)',
          rows: two(adjustment, { user_id: member, idempotency_key: '' }),
        },
        {
          why: 'the same key for two members',
          rows: two(
            adjustment,
            { user_id: member, idempotency_key: 'grant-2' },
            { user_id: other, idempotency_key: 'grant-2' },
          ),
        },
      ],
    },

    // payout_records
    {
      name: 'uniq_payout_record_origin',
      table: 'payout_records',
      refused: [
        {
          why: 'the same source row twice',
          rows: two(payoutRecord, {
            origin_collection: 'conversions',
            origin_id: linked,
          }),
        },
      ],
      kept: [
        {
          why: 'the same id in the other source collection',
          rows: two(
            payoutRecord,
            { origin_collection: 'conversions', origin_id: linked },
            { origin_collection: 'walletadjustments', origin_id: linked },
          ),
        },
        {
          why: 'two source rows of one collection',
          rows: two(
            payoutRecord,
            { origin_collection: 'conversions', origin_id: member },
            { origin_collection: 'conversions', origin_id: other },
          ),
        },
      ],
    },

    // withdraw_methods (MongoDB withdrawmethods)
    {
      name: 'uniq_withdraw_method_user_account_no',
      table: 'withdraw_methods',
      refused: [
        {
          why: 'one member saving one account twice',
          rows: two(withdrawMethod, {
            user_id: member,
            account_no: '1234567890',
          }),
        },
      ],
      kept: [
        {
          why: 'two empty account numbers (outside `$gt: ""`)',
          rows: two(withdrawMethod, { user_id: member, account_no: '' }),
        },
        {
          why: 'the same account for two members',
          rows: two(
            withdrawMethod,
            { user_id: member, account_no: '2234567890' },
            { user_id: other, account_no: '2234567890' },
          ),
        },
      ],
    },

    // scheduled_rewards
    {
      name: 'uniq_scheduled_reward_user_key',
      table: 'scheduled_rewards',
      refused: [
        {
          why: 'one member, one key, twice',
          rows: two(scheduled, {
            user_id: member,
            idempotency_key: 'list-row-1',
          }),
        },
      ],
      kept: [
        {
          why: 'the same key for two members',
          rows: two(
            scheduled,
            { user_id: member, idempotency_key: 'list-row-2' },
            { user_id: other, idempotency_key: 'list-row-2' },
          ),
        },
      ],
    },

    // reward_key_refusals and reward_key_releases
    {
      name: 'uniq_reward_key_refusal_key',
      table: 'reward_key_refusals',
      refused: [
        {
          why: 'the same key, even for another member',
          rows: two(
            refusal,
            { idempotency_key: 'refused-1', user_id: member },
            { idempotency_key: 'refused-1', user_id: other },
          ),
        },
      ],
      kept: [],
    },
    {
      name: 'uniq_reward_key_release_key',
      table: 'reward_key_releases',
      refused: [
        {
          why: 'the same key, even for another member',
          rows: two(
            release,
            { idempotency_key: 'released-1', user_id: member },
            { idempotency_key: 'released-1', user_id: other },
          ),
        },
      ],
      kept: [],
    },

    // withdraw_fee_coupons and their redemptions
    {
      name: 'code_1',
      table: 'withdraw_fee_coupons',
      refused: [
        { why: 'the same code', rows: two(coupon, { code: 'SAVE10' }) },
      ],
      kept: [],
    },
    {
      name: 'coupon_id_1_user_id_1_withdraw_id_1',
      table: 'withdraw_fee_coupon_redemptions',
      refused: [
        {
          why: 'one coupon on one withdrawal of one member, twice',
          rows: two(redemption, {
            coupon_id: linked,
            user_id: member,
            withdraw_id: other,
          }),
        },
      ],
      kept: [
        {
          why: 'another coupon',
          rows: two(
            redemption,
            { coupon_id: linked, user_id: member, withdraw_id: other },
            { coupon_id: oid(), user_id: member, withdraw_id: other },
          ),
        },
        {
          why: 'another member',
          rows: two(
            redemption,
            { coupon_id: linked, user_id: member, withdraw_id: other },
            { coupon_id: linked, user_id: oid(), withdraw_id: other },
          ),
        },
        {
          why: 'another withdrawal',
          rows: two(
            redemption,
            { coupon_id: linked, user_id: member, withdraw_id: other },
            { coupon_id: linked, user_id: member, withdraw_id: oid() },
          ),
        },
      ],
    },

    // gogopass_benefit_redemptions
    {
      name: 'uniq_gogopass_withdraw_benefit',
      table: 'gogopass_benefit_redemptions',
      refused: [
        {
          // Another member and slot, so only this key can refuse it.
          why: 'one benefit on one withdrawal, twice',
          rows: two(
            gogopass,
            { withdraw_id: linked, user_id: member, slot: 1 },
            { withdraw_id: linked, user_id: other, slot: 2 },
          ),
        },
      ],
      kept: [
        {
          why: 'another benefit on the same withdrawal',
          rows: two(
            gogopass,
            { withdraw_id: linked, benefit_key: 'withdraw_fee_waiver_v1' },
            { withdraw_id: linked, benefit_key: 'another_benefit' },
          ),
        },
      ],
    },
    {
      name: 'uniq_gogopass_monthly_benefit_slot',
      table: 'gogopass_benefit_redemptions',
      refused: [
        {
          why: 'one slot of one month taken twice by one member',
          rows: two(gogopass, {
            user_id: member,
            period_start: '2026-11-01T00:00:00.000Z',
            slot: 1,
          }),
        },
      ],
      kept: [
        {
          why: 'the other slot',
          rows: two(
            gogopass,
            {
              user_id: member,
              period_start: '2026-11-01T00:00:00.000Z',
              slot: 1,
            },
            {
              user_id: member,
              period_start: '2026-11-01T00:00:00.000Z',
              slot: 2,
            },
          ),
        },
        {
          why: 'another month',
          rows: two(
            gogopass,
            {
              user_id: member,
              period_start: '2026-11-01T00:00:00.000Z',
              slot: 1,
            },
            {
              user_id: member,
              period_start: '2026-12-01T00:00:00.000Z',
              slot: 1,
            },
          ),
        },
        {
          why: 'another benefit',
          rows: two(
            gogopass,
            { user_id: member, benefit_key: 'withdraw_fee_waiver_v1', slot: 1 },
            { user_id: member, benefit_key: 'another_benefit', slot: 1 },
          ),
        },
        {
          why: 'another member',
          rows: two(
            gogopass,
            {
              user_id: member,
              period_start: '2026-11-01T00:00:00.000Z',
              slot: 1,
            },
            {
              user_id: other,
              period_start: '2026-11-01T00:00:00.000Z',
              slot: 1,
            },
          ),
        },
      ],
    },
  ];
}

const CASES = cases();

describeLive('the money unique keys on PostgreSQL (#6409)', () => {
  jest.setTimeout(120_000);
  let server: TestPostgres;
  let schema: string;
  let pool: Pool;

  beforeAll(async () => {
    server = await startTestPostgres();
    schema = await server.createSchema('moneykeys');
    pool = server.newPool(2);
    await applyAllMigrations(pool, schema);
  });

  afterAll(async () => {
    await server?.stop();
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE ${MONEY_CORE_TABLES.map((table) => `"${schema}"."${table}"`).join(', ')}`,
    );
  });

  const insert = (item: Put): Promise<void> =>
    insertRow(pool, schema, item.table, item.row);

  async function count(table: MoneyCoreTable): Promise<number> {
    const result = await pool.query(
      `SELECT count(*)::int AS n FROM "${schema}"."${table}"`,
    );
    return (result.rows[0] as { n: number }).n;
  }

  it('has a case for every unique index on the money tables, and every case names one that exists', async () => {
    const result = await pool.query(
      `SELECT c.relname AS name, t.relname AS table
         FROM pg_index i
         JOIN pg_class c ON c.oid = i.indexrelid
         JOIN pg_class t ON t.oid = i.indrelid
         JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = $1 AND i.indisunique AND NOT i.indisprimary
          AND t.relname::text = ANY($2::text[])`,
      [schema, [...MONEY_CORE_TABLES]],
    );
    const built = (result.rows as Array<{ name: string; table: string }>)
      .map((row) => `${row.table}.${row.name}`)
      .sort();
    const tested = CASES.map((key) => `${key.table}.${key.name}`).sort();
    expect(built).toEqual(tested);
  });

  describe.each(CASES)('$name on $table', (key) => {
    it.each(key.refused)('refuses a second row: $why', async (pair) => {
      for (const item of pair.setup ?? []) await insert(item);
      await insert(pair.rows[0]);
      await expect(insert(pair.rows[1])).rejects.toMatchObject({
        code: '23505',
        constraint: key.name,
      });
      expect(await count(key.table)).toBe(1);
    });

    if (key.kept.length > 0) {
      it.each(key.kept)('keeps both rows: $why', async (pair) => {
        for (const item of pair.setup ?? []) await insert(item);
        await insert(pair.rows[0]);
        await insert(pair.rows[1]);
        expect(await count(pair.rows[1].table)).toBe(2);
      });
    }
  });
});
