import { Types } from 'mongoose';
import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import { ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY } from './account-closure-payout';
import type { AccountClosurePayoutPort } from './account-closure-payout.port';

/**
 * The behaviour every AccountClosurePayoutPort adapter keeps (#6405 Part 20a,
 * PR B). It runs on the real MongoDB adapter over a replica set
 * (`account-closure-payout.port.contract.mongo.spec.ts`) and on the same
 * adapter over in-memory collection stand-ins
 * (`account-closure-payout.port.contract.fake.spec.ts`).
 *
 * The three reads are the ones the Part 10 recordings pin
 * (`apps/api/src/test-support/recorded/account-closure-payout/`): each filter
 * clause has a decoy that differs in that clause alone, each read is lean (a
 * value the schema would cast is answered as stored), each projection is
 * pinned by stored fields it must leave out, and each refused read rejects
 * instead of answering nothing.
 */

type Row = Record<string, unknown>;

export type AccountClosurePayoutSeed = {
  users?: Row[];
  withdraws?: Row[];
  withdrawmethods?: Row[];
};

export type AccountClosurePayoutHarness = {
  port(): AccountClosurePayoutPort;
  /** Every collection refuses every read (code 2 on Mongo). */
  brokenPort(): AccountClosurePayoutPort;
  /** Optional matcher for store-down read errors (defaults to Mongo `{ code: 2 }`). */
  readErrorMatch?: Record<string, unknown>;
  /** Whether the store allows two rows with the same `(user_id.hex, idempotency_key)` differing only in BSON ObjectId vs string type (defaults true). */
  supportsMixedBsonTypeSameUserIdKey?: boolean;
  reset(): Promise<void>;
  seed(rows: AccountClosurePayoutSeed): Promise<void>;
};

/** 6405, group 0x20, then the row's number: the same id on every run. */
function oid(n: number): Types.ObjectId {
  return new Types.ObjectId(`640520${n.toString(16).padStart(18, '0')}`);
}

const MEMBER = oid(1);
const OTHER_MEMBER = oid(2);
const UNKNOWN_MEMBER = oid(3);
const KEY = ACCOUNT_CLOSURE_PAYOUT_IDEMPOTENCY_KEY;

const DELETION_AT = new Date('2026-10-30T03:00:00.000Z');
const SAVED_AT = new Date('2026-09-01T00:00:00.000Z');

function memberRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    id_firebase: `fb-closure-${id.toHexString().slice(-4)}`,
    username: 'closure member',
    email: 'closure.member@example.test',
    market: 'TH',
    wallet_frozen: false,
    anonymized_at: null,
    deletion_requested_at: DELETION_AT,
    ...extra,
  };
}

function withdrawRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    user_id: MEMBER,
    idempotency_key: KEY,
    status: 'pending',
    amount_net: 1234.56,
    amount_total: 1234.56,
    currency: 'THB',
    account_name: 'Closure Member',
    account_number: '0012345678',
    bank_name: 'KBANK',
    ...extra,
  };
}

function methodRow(id: Types.ObjectId, extra: Row = {}): Row {
  return {
    _id: id,
    user_id: MEMBER,
    account_no: `00${id.toHexString().slice(-8)}`,
    account_name: 'Closure Member',
    bank_name: 'KBANK',
    bank_code: '004',
    is_default: false,
    needs_update_at: null,
    createdAt: SAVED_AT,
    updatedAt: SAVED_AT,
    ...extra,
  };
}

/** The member read keeps `_id` and the four plan fields. */
function memberProjected(row: Row): Row {
  const keep = [
    '_id',
    'market',
    'wallet_frozen',
    'anonymized_at',
    'deletion_requested_at',
  ];
  return Object.fromEntries(
    Object.entries(row).filter(([key]) => keep.includes(key)),
  );
}

/** The method read has no sort, so the contract compares rows by id. */
function byId(rows: readonly Row[]): Row[] {
  return [...rows].sort((left, right) =>
    (left._id as Types.ObjectId)
      .toHexString()
      .localeCompare((right._id as Types.ObjectId).toHexString()),
  );
}

export function describeAccountClosurePayoutPortContract(
  name: string,
  harness: () => AccountClosurePayoutHarness,
) {
  describe(`AccountClosurePayoutPort contract (${name})`, () => {
    beforeEach(async () => {
      await harness().reset();
    });

    it('closureMember answers the member _id and the four plan fields only, as stored', async () => {
      const { port, seed } = harness();
      const stored = memberRow(MEMBER, {
        wallet_frozen_at: SAVED_AT,
        deletion_reason: 'moving abroad',
      });
      await seed({
        users: [
          memberRow(OTHER_MEMBER, { market: 'VN', wallet_frozen: true }),
          stored,
        ],
      });

      const member = await port().closureMember(MEMBER);

      expectPlainRow(member);
      expect(member).toStrictEqual({
        _id: MEMBER,
        market: 'TH',
        wallet_frozen: false,
        anonymized_at: null,
        deletion_requested_at: DELETION_AT,
      });
      expect(member).toStrictEqual(memberProjected(stored));
      expect(member!.deletion_requested_at).toBeInstanceOf(Date);
    });

    it('closureMember answers null for an id no member has', async () => {
      const { port, seed } = harness();
      await seed({ users: [memberRow(MEMBER), memberRow(OTHER_MEMBER)] });

      await expect(port().closureMember(UNKNOWN_MEMBER)).resolves.toBeNull();
    });

    it('closureMember answers values the schema would cast as stored, and leaves absent fields absent', async () => {
      const { port, seed } = harness();
      await seed({
        users: [
          memberRow(MEMBER, {
            market: 7,
            wallet_frozen: 'true',
            anonymized_at: '2026-10-01T00:00:00.000Z',
            deletion_requested_at: '2026-10-30T03:00:00.000Z',
          }),
          {
            _id: OTHER_MEMBER,
            id_firebase: 'fb-closure-bare',
            username: 'bare member',
          },
        ],
      });

      await expect(port().closureMember(MEMBER)).resolves.toStrictEqual({
        _id: MEMBER,
        market: 7,
        wallet_frozen: 'true',
        anonymized_at: '2026-10-01T00:00:00.000Z',
        deletion_requested_at: '2026-10-30T03:00:00.000Z',
      });
      await expect(port().closureMember(OTHER_MEMBER)).resolves.toStrictEqual({
        _id: OTHER_MEMBER,
      });
    });

    it('filedClosurePayout answers only the _id of the member closure payout, whatever its status', async () => {
      const {
        port,
        seed,
        supportsMixedBsonTypeSameUserIdKey = true,
      } = harness();
      await seed({
        withdraws: [
          // Decoys, each differing from the filed payout in one clause.
          withdrawRow(oid(0x101), { user_id: OTHER_MEMBER }),
          ...(supportsMixedBsonTypeSameUserIdKey
            ? [withdrawRow(oid(0x102), { user_id: MEMBER.toHexString() })]
            : []),
          withdrawRow(oid(0x103), { idempotency_key: 'account-closure:v2' }),
          withdrawRow(oid(0x104), { idempotency_key: KEY.toUpperCase() }),
          withdrawRow(oid(0x105), { idempotency_key: undefined }),
          withdrawRow(oid(0x110), { status: 'rejected' }),
        ].map(absentKeysOut),
      });

      const filed = await port().filedClosurePayout(MEMBER, KEY);

      expectPlainRow(filed);
      expect(filed).toStrictEqual({ _id: oid(0x110) });
    });

    it('filedClosurePayout answers null when only decoys are stored', async () => {
      const { port, seed } = harness();
      await expect(port().filedClosurePayout(MEMBER, KEY)).resolves.toBeNull();
      await seed({
        withdraws: [
          withdrawRow(oid(0x101), { user_id: OTHER_MEMBER }),
          withdrawRow(oid(0x102), { user_id: MEMBER.toHexString() }),
          withdrawRow(oid(0x103), { idempotency_key: 'account-closure:v2' }),
        ],
      });

      await expect(port().filedClosurePayout(MEMBER, KEY)).resolves.toBeNull();
      await expect(
        port().filedClosurePayout(OTHER_MEMBER, 'account-closure:v2'),
      ).resolves.toBeNull();
    });

    it('filedClosurePayout matches the key it is given, not a fixed one', async () => {
      const { port, seed } = harness();
      await seed({
        withdraws: [
          withdrawRow(oid(0x120), { idempotency_key: 'account-closure:v2' }),
        ],
      });

      await expect(
        port().filedClosurePayout(MEMBER, 'account-closure:v2'),
      ).resolves.toStrictEqual({ _id: oid(0x120) });
      await expect(port().filedClosurePayout(MEMBER, KEY)).resolves.toBeNull();
    });

    it('savedMethods answers every method saved under the member, whole and as stored', async () => {
      const { port, seed } = harness();
      const kept = [
        methodRow(oid(0x201), { is_default: true }),
        methodRow(oid(0x202), {
          needs_update_at: new Date('2026-10-02T00:00:00.000Z'),
          needs_update_reason: 'transfer_returned',
        }),
        methodRow(oid(0x203), {
          is_default: 'true',
          account_no: 12345678,
          createdAt: '2026-09-02T00:00:00.000Z',
        }),
      ];
      await seed({
        withdrawmethods: [
          ...kept,
          // Decoys, each differing from a kept method in one clause.
          methodRow(oid(0x2f1), { user_id: OTHER_MEMBER }),
          methodRow(oid(0x2f2), { user_id: MEMBER.toHexString() }),
        ],
      });

      const methods = (await port().savedMethods(MEMBER)) as Row[];

      methods.forEach((method) => expectPlainRow(method));
      expect(byId(methods)).toStrictEqual(kept);
    });

    it('savedMethods answers an empty list when the member saved none', async () => {
      const { port, seed } = harness();
      await expect(port().savedMethods(MEMBER)).resolves.toEqual([]);
      await seed({
        withdrawmethods: [methodRow(oid(0x2f1), { user_id: OTHER_MEMBER })],
      });

      await expect(port().savedMethods(MEMBER)).resolves.toEqual([]);
    });

    it('closureMember propagates a refused member read', async () => {
      const h = harness();
      await expect(h.brokenPort().closureMember(MEMBER)).rejects.toMatchObject(
        h.readErrorMatch ?? { code: 2 },
      );
    });

    it('filedClosurePayout propagates a refused withdrawal read', async () => {
      const h = harness();
      await expect(
        h.brokenPort().filedClosurePayout(MEMBER, KEY),
      ).rejects.toMatchObject(h.readErrorMatch ?? { code: 2 });
    });

    it('savedMethods propagates a refused method read', async () => {
      const h = harness();
      await expect(h.brokenPort().savedMethods(MEMBER)).rejects.toMatchObject(
        h.readErrorMatch ?? { code: 2 },
      );
    });
  });
}

/**
 * The row without its `undefined` keys: the driver would store each as
 * `null`, and a decoy named for an absent field must not hold a null one.
 */
function absentKeysOut(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}
