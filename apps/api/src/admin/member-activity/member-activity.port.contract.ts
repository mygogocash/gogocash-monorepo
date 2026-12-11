import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';
import {
  QUEST_REWARD_OFFER_NAME,
  REFERRAL_BONUS_OFFER_NAME,
} from 'src/withdraw/synthetic-payout-conversion';

import type { AdminCountrySet } from '../scope/admin-geo-scope';
import {
  MEMBER_ACTIVITY_EVENT_READS,
  type MemberActivityEventQuery,
  type MemberActivityPort,
  type MemberActivitySource,
} from './member-activity.port';
import {
  MEMBER_ACTIVITY_CORE_TYPES,
  type MemberActivityCoreType,
} from './member-activity.types';
import type {
  MemberMessagesPageQuery,
  MemberMessagesPort,
} from './member-messages.port';

/**
 * The contract every adapter of the admin member page's two ports keeps
 * (#6402 Part 7): `MemberActivityPort` (the timeline) and
 * `MemberMessagesPort` (the Messages tab). The fake store runs it in CI
 * (`member-activity.port.contract.fake.spec.ts`); a real replica set runs it
 * with `npm run test:mongo` (`member-activity.port.contract.mongo.spec.ts`),
 * which also pins the collection names. Data is synthetic.
 *
 * Every filter clause has a decoy that differs from a wanted row in that
 * clause alone, every `$or` and `$in` branch has a row that matches through it
 * alone, the friends' market scope is read for a set that holds Thailand after
 * another market, every read pins the exact keys of its rows, each page pins
 * its order, its slice and its count, and every method rejects on a store
 * that is down, except where a search no field can match sends no read.
 */
export interface MemberActivityContractHarness {
  /** The timeline port over the stores the suite empties before each test. */
  activity(): MemberActivityPort;
  /** The Messages port over the same stores. */
  messages(): MemberMessagesPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the ports. */
  store(kind: StoreKind, ...rows: Row[]): Promise<void>;
  /** A timeline port whose database fails every read. */
  brokenActivity(): MemberActivityPort;
  /** A Messages port whose database fails every read. */
  brokenMessages(): MemberMessagesPort;
  /**
   * False on PostgreSQL, where `0045` `notification_deliveries.user_id` is a
   * single `text CHECK (24-hex)` column without a BSON `user_id_kind` marker.
   */
  readonly supportsTextUserId?: boolean;
  /**
   * False on PostgreSQL, where `offers` enforces unique `(source, offer_id)`
   * `NULLS NOT DISTINCT` (`source_1_offer_id_1`), so duplicate `(involve, 701)`
   * pairs instead test `(undefined, 701)` alongside `('involve', 701)`.
   */
  readonly supportsDuplicateOfferIdentity?: boolean;
}

/** The collections the two ports read. */
export type StoreKind =
  | 'users'
  | 'myCashback'
  | 'withdraws'
  | 'conversions'
  | 'adjustments'
  | 'points'
  | 'feeRates'
  | 'offers'
  | 'deliveries';

type Row = Record<string, unknown>;

/** A 24-hex id: `a7` (Part 7), the kind, then the row number. */
const hexOf = (kind: number, n: number) =>
  `a7${kind.toString(16).padStart(2, '0')}${n.toString(16).padStart(20, '0')}`;
const idOf = (kind: number, n: number) => new Types.ObjectId(hexOf(kind, n));

const MEMBER = idOf(1, 1);
const OTHER = idOf(1, 2);
const MEMBER_HEX = MEMBER.toHexString();
const OTHER_HEX = OTHER.toHexString();
/** Stored on rows and never read. */
const SECRET = 'synthetic-never-read';

/** 05:00 UTC on day `day` of November 2026, plus `ms`. */
const T = (day: number, ms = 0) => new Date(Date.UTC(2026, 10, day, 5) + ms);

const KIND_OF: Record<MemberActivitySource, StoreKind> = {
  withdraw: 'withdraws',
  conversion: 'conversions',
  adjustment: 'adjustments',
  point: 'points',
  friend: 'users',
};

/** The fields each record's read projects, besides `_id`. */
const FIELDS: Record<MemberActivitySource, readonly string[]> = {
  withdraw: [
    'status',
    'amount_total',
    'amount_net',
    'currency',
    'createdAt',
    'updatedAt',
    'approved_at',
    'paid_at',
    'returned_at',
  ],
  conversion: [
    'offer_name',
    'quest_synthetic_reward',
    'conversion_status',
    'currency',
    'payout',
    'payoutNew',
    'datetime_conversion',
    'lifecycle_occurred_at',
    'referral_bonus_reversal_open_at',
    'referral_bonus_reversal_final_at',
  ],
  adjustment: [
    'type',
    'amount',
    'currency',
    'reason',
    'createdAt',
    'partner_reversal',
  ],
  point: ['type', 'point', 'action', 'createdAt'],
  friend: ['createdAt'],
};

/** Row `n` of a record, the member's, with fields no read returns. */
const BASE: Record<MemberActivitySource, (n: number) => Row> = {
  withdraw: (n) => ({
    _id: idOf(2, n),
    user_id: MEMBER,
    status: 'pending',
    amount_total: 100,
    amount_net: 97,
    currency: 'THB',
    account_number: SECRET,
    idempotency_key: `${SECRET}-withdraw-${n}`,
  }),
  conversion: (n) => ({
    _id: idOf(3, n),
    conversion_id: 700_000 + n,
    user_id: MEMBER,
    offer_id: 701,
    source: 'involve',
    offer_name: 'Synthetic Shop',
    market: 'TH',
    conversion_status: 'pending',
    currency: 'THB',
    payout: 100,
  }),
  adjustment: (n) => ({
    _id: idOf(4, n),
    user_id: MEMBER,
    type: 'credit',
    amount: 50,
    currency: 'THB',
    reason: 'Synthetic note',
    idempotency_key: `${SECRET}-adjustment-${n}`,
  }),
  point: (n) => ({
    _id: idOf(5, n),
    user_id: MEMBER,
    type: 'add',
    point: 10,
    action: 'Synthetic quest',
    idempotency_key: `${SECRET}-point-${n}`,
  }),
  friend: (n) => ({
    _id: idOf(6, n),
    id_firebase: `synthetic-friend-${n}`,
    email: `synthetic-friend-${n}@example.invalid`,
    username: `synthetic-friend-${n}`,
    referred_by: MEMBER_HEX,
    market: 'TH',
  }),
};

/** What each type needs beyond its record's base row to be wanted. */
const WANTED: Record<MemberActivityCoreType, Row> = {
  withdrawal_requested: {},
  withdrawal_approved: {},
  withdrawal_paid: {},
  withdrawal_rejected: { status: 'rejected' },
  withdrawal_returned: {},
  cashback_tracked: {},
  cashback_approved: { conversion_status: 'approved' },
  reward: { offer_name: QUEST_REWARD_OFFER_NAME },
  invite_reward: { offer_name: REFERRAL_BONUS_OFFER_NAME },
  wallet_credit: { type: 'credit' },
  wallet_debit: { type: 'debit' },
  points_earned: { type: 'add' },
  points_removed: { type: 'remove' },
  invite_joined: {},
};

/** The text fields a type's search reads, when it has any. */
const TEXT_FIELD: Partial<Record<MemberActivityCoreType, string>> = {
  cashback_tracked: 'offer_name',
  cashback_approved: 'offer_name',
  wallet_credit: 'reason',
  wallet_debit: 'reason',
};

/** A row of `type` wanted for the member, dated `at`, with `over` on top. */
function eventRow(
  type: MemberActivityCoreType,
  n: number,
  at: Date | string,
  over: Row = {},
): Row {
  const { source, timeField } = MEMBER_ACTIVITY_EVENT_READS[type];
  const row: Row = { ...BASE[source](n), ...WANTED[type], [timeField]: at };
  for (const [key, value] of Object.entries(over)) {
    if (value === undefined) delete row[key];
    else row[key] = value;
  }
  return row;
}

/** The same row, but another member's. */
const otherMembers = (type: MemberActivityCoreType): Row =>
  MEMBER_ACTIVITY_EVENT_READS[type].source === 'friend'
    ? { referred_by: OTHER_HEX }
    : { user_id: OTHER };

/** The keys a read returns for a stored row of `type`. */
function keysOf(type: MemberActivityCoreType, stored: Row): string[] {
  const fields = FIELDS[MEMBER_ACTIVITY_EVENT_READS[type].source];
  return ['_id', ...Object.keys(stored).filter((key) => fields.includes(key))];
}

const ask = (
  type: MemberActivityCoreType,
  over: Partial<MemberActivityEventQuery> = {},
): MemberActivityEventQuery => ({
  type,
  memberId: MEMBER_HEX,
  search: '',
  countrySet: 'all',
  ...over,
});

const idsOf = (rows: ReadonlyArray<{ _id: unknown }>) =>
  rows.map((row) => row._id);
const hex = (row: Row) => (row._id as Types.ObjectId).toHexString();

/** A fee rate of 10% with a global Max cap of 400. */
const FEE = { system: 10, max_cap: 400 };

const offerRow = (n: number, over: Row) => ({
  _id: idOf(7, n),
  offer_name: `Synthetic Shop Row ${n}`,
  ...over,
});

function delivery(n: number, over: Row = {}): Row {
  return {
    _id: idOf(8, n),
    user_id: MEMBER,
    event_key: 'withdrawal.paid',
    channel: 'email',
    status: 'sent',
    provider_message_id: `synthetic-provider-${n}`,
    sent_at: T(10, n * 1000 + 5),
    createdAt: T(10, n * 1000),
    idempotency_key: `${SECRET}-delivery-${n}`,
    vars: { amount: 1, merchant: SECRET },
    ...over,
  };
}

const MESSAGE_FIELDS = [
  'event_key',
  'channel',
  'status',
  'provider_error_kind',
  'provider_message_id',
  'provider_outcome',
  'sent_at',
  'createdAt',
];

export function describeMemberActivityPortContract(
  name: string,
  harnessOf: () => MemberActivityContractHarness,
): void {
  describe(`MemberActivityPort and MemberMessagesPort contract: ${name}`, () => {
    const harness = harnessOf();
    const timeline = () => harness.activity();
    const store = (type: MemberActivityCoreType, ...rows: Row[]) =>
      harness.store(KIND_OF[MEMBER_ACTIVITY_EVENT_READS[type].source], ...rows);
    const read = async (
      query: MemberActivityEventQuery,
      limit = 50,
      fee: Row | null = null,
    ) => ({
      rows: await timeline().eventRows(query, limit, fee),
      total: await timeline().countEvents(query),
    });

    beforeEach(async () => {
      await harness.reset();
    });

    describe('findMyCashbackAccount', () => {
      it('answers the account with its id as text', async () => {
        await harness.store('myCashback', {
          _id: idOf(9, 1),
          buyerId: SECRET,
          buyerToken: SECRET,
        });
        const account = await timeline().findMyCashbackAccount(hexOf(9, 1));
        expectExactPortRow(account, ['_id']);
        expect(account).toEqual({ _id: hexOf(9, 1) });
      });

      it('answers null for an id no account has, a member id included', async () => {
        await harness.store('myCashback', { _id: idOf(9, 2), buyerId: SECRET });
        await harness.store('users', { ...BASE.friend(1), _id: idOf(9, 3) });
        await expect(
          timeline().findMyCashbackAccount(hexOf(9, 3)),
        ).resolves.toBeNull();
      });

      it('rejects on a store that is down', async () => {
        await expect(
          harness.brokenActivity().findMyCashbackAccount(hexOf(9, 1)),
        ).rejects.toThrow();
      });
    });

    describe('firstFeeRate', () => {
      it('answers null when no fee rate is stored', async () => {
        await expect(timeline().firstFeeRate()).resolves.toBeNull();
      });

      it('answers the fee and the cap of the first stored row only', async () => {
        await harness.store(
          'feeRates',
          { _id: idOf(10, 1), system: 10, max_cap: 400, createdAt: T(1) },
          { _id: idOf(10, 2), system: 90, max_cap: 1, createdAt: T(2) },
        );
        const fee = await timeline().firstFeeRate();
        expectExactPortRow(fee, ['system', 'max_cap']);
        expect(fee).toEqual({ system: 10, max_cap: 400 });
      });

      it('leaves out a field the row lacks and keeps a null one', async () => {
        await harness.store('feeRates', { _id: idOf(10, 3), system: null });
        const fee = await timeline().firstFeeRate();
        expectExactPortRow(fee, ['system']);
        expect(fee).toEqual({ system: null });
      });

      it('rejects on a store that is down', async () => {
        await expect(harness.brokenActivity().firstFeeRate()).rejects.toThrow();
      });
    });

    describe.each(MEMBER_ACTIVITY_CORE_TYPES)(
      'eventRows and countEvents: %s',
      (type) => {
        const { timeField } = MEMBER_ACTIVITY_EVENT_READS[type];

        it("keeps the member's rows newest first, the higher id first at one time, and counts them", async () => {
          const older = eventRow(type, 1, T(1));
          const tieLow = eventRow(type, 2, T(3));
          const tieHigh = eventRow(type, 3, T(3));
          await store(type, tieLow, older, tieHigh);
          const { rows, total } = await read(ask(type));
          expect(idsOf(rows)).toEqual([hex(tieHigh), hex(tieLow), hex(older)]);
          expect(total).toBe(3);
        });

        it("leaves out another member's row and a row whose time is text", async () => {
          const wanted = eventRow(type, 1, T(2));
          await store(
            type,
            wanted,
            eventRow(type, 2, T(3), otherMembers(type)),
            eventRow(type, 3, T(4).toISOString()),
          );
          const { rows, total } = await read(ask(type));
          expect(idsOf(rows)).toEqual([hex(wanted)]);
          expect(total).toBe(1);
        });

        it('returns exactly the projected fields, the id as text', async () => {
          const wanted = eventRow(type, 1, T(2));
          await store(type, wanted);
          const { rows } = await read(ask(type));
          expect(rows).toHaveLength(1);
          expectExactPortRow(rows[0], keysOf(type, wanted));
          expect(rows[0][timeField]).toEqual(T(2));
        });

        it('keeps the newest `limit` rows and still counts every one', async () => {
          const rows = [1, 2, 3].map((n) => eventRow(type, n, T(n)));
          await store(type, ...rows);
          const page = await read(ask(type), 2);
          expect(idsOf(page.rows)).toEqual([hex(rows[2]), hex(rows[1])]);
          expect(page.total).toBe(3);
        });

        it('keeps the range: its start in, the instant before out, the instant before its end in, its end out', async () => {
          const start = T(5);
          const endExclusive = T(6);
          const before = eventRow(type, 1, new Date(start.getTime() - 1));
          const first = eventRow(type, 2, start);
          const last = eventRow(type, 3, new Date(endExclusive.getTime() - 1));
          const after = eventRow(type, 4, endExclusive);
          await store(type, before, first, last, after);

          const both = await read(ask(type, { start, endExclusive }));
          expect(idsOf(both.rows)).toEqual([hex(last), hex(first)]);
          expect(both.total).toBe(2);
          const from = await read(ask(type, { start }));
          expect(idsOf(from.rows)).toEqual([hex(after), hex(last), hex(first)]);
          const to = await read(ask(type, { endExclusive }));
          expect(idsOf(to.rows)).toEqual([hex(last), hex(first), hex(before)]);
        });

        it('finds a row by its id, written in upper case, and no other', async () => {
          const found = eventRow(type, 1, T(2));
          await store(type, found, eventRow(type, 2, T(3)));
          const { rows, total } = await read(
            ask(type, { search: hex(found).toUpperCase() }),
          );
          expect(idsOf(rows)).toEqual([hex(found)]);
          expect(total).toBe(1);
        });

        it('rejects both reads on a store that is down', async () => {
          const broken = harness.brokenActivity();
          await expect(broken.eventRows(ask(type), 10, null)).rejects.toThrow();
          await expect(broken.eventRows(ask(type), 10, FEE)).rejects.toThrow();
          await expect(broken.countEvents(ask(type))).rejects.toThrow();
        });

        if (TEXT_FIELD[type]) {
          const field = TEXT_FIELD[type]!;
          it(`finds text in ${field}, case ignored, every character as written`, async () => {
            const plainMatch = eventRow(type, 1, T(1), {
              [field]: 'Synthetic A.c (50% off)',
            });
            const caseMatch = eventRow(type, 2, T(2), {
              [field]: 'SYNTHETIC a.C (50% OFF) tail',
            });
            const dotDecoy = eventRow(type, 3, T(3), {
              [field]: 'Synthetic Abc (50% off)',
            });
            const other = eventRow(type, 4, T(4), {
              [field]: 'Synthetic note',
            });
            await store(type, plainMatch, caseMatch, dotDecoy, other);
            const { rows, total } = await read(
              ask(type, { search: 'a.c (50% off)' }),
            );
            expect(idsOf(rows)).toEqual([hex(caseMatch), hex(plainMatch)]);
            expect(total).toBe(2);
          });
        } else {
          it('finds nothing for text that is no id, and sends no read', async () => {
            await store(type, eventRow(type, 1, T(1)));
            const search = 'synthetic';
            expect(await read(ask(type, { search }))).toEqual({
              rows: [],
              total: 0,
            });
            // A port over a store that is down answers the same: no read was sent.
            const broken = harness.brokenActivity();
            await expect(
              broken.eventRows(ask(type, { search }), 10, FEE),
            ).resolves.toEqual([]);
            await expect(
              broken.countEvents(ask(type, { search })),
            ).resolves.toBe(0);
          });
        }
      },
    );

    describe('what each type keeps of its record', () => {
      const DECOYS: Array<[MemberActivityCoreType, string, Row]> = [
        [
          'withdrawal_rejected',
          'a withdrawal that is not rejected',
          { status: 'pending' },
        ],
        [
          'cashback_tracked',
          'a row flagged as a synthetic reward',
          { quest_synthetic_reward: true },
        ],
        [
          'cashback_tracked',
          'a quest prize',
          { offer_name: QUEST_REWARD_OFFER_NAME },
        ],
        [
          'cashback_tracked',
          'an invite bonus',
          { offer_name: REFERRAL_BONUS_OFFER_NAME },
        ],
        [
          'cashback_approved',
          'a pending purchase',
          { conversion_status: 'pending' },
        ],
        [
          'cashback_approved',
          'a status that only holds "approved"',
          { conversion_status: 'not approved' },
        ],
        [
          'cashback_approved',
          'a row flagged as a synthetic reward',
          { quest_synthetic_reward: true },
        ],
        [
          'cashback_approved',
          'a quest prize',
          { offer_name: QUEST_REWARD_OFFER_NAME },
        ],
        [
          'cashback_approved',
          'an invite bonus',
          { offer_name: REFERRAL_BONUS_OFFER_NAME },
        ],
        [
          'reward',
          'an invite bonus flagged as a synthetic reward',
          {
            offer_name: REFERRAL_BONUS_OFFER_NAME,
            quest_synthetic_reward: true,
          },
        ],
        [
          'reward',
          'a purchase whose flag is false',
          {
            offer_name: 'Synthetic Admin Reward',
            quest_synthetic_reward: false,
          },
        ],
        [
          'invite_reward',
          'a quest prize',
          { offer_name: QUEST_REWARD_OFFER_NAME },
        ],
        ['wallet_credit', 'a debit', { type: 'debit' }],
        ['wallet_credit', 'a line that is neither', { type: 'freeze' }],
        ['wallet_debit', 'a credit', { type: 'credit' }],
        ['points_earned', 'points removed', { type: 'remove' }],
        ['points_earned', 'points of another kind', { type: 'expire' }],
        ['points_removed', 'points earned', { type: 'add' }],
        ['invite_joined', 'a friend in Vietnam', { market: 'VN' }],
        ['invite_joined', 'a friend with no market', { market: undefined }],
        [
          'invite_joined',
          'a friend whose inviter is stored as an ObjectId',
          { referred_by: MEMBER },
        ],
      ];
      it.each(DECOYS)('%s leaves out %s', async (type, _what, decoy) => {
        const wanted = eventRow(type, 1, T(1));
        await store(type, wanted, eventRow(type, 2, T(2), decoy));
        const { rows, total } = await read(ask(type));
        expect(idsOf(rows)).toEqual([hex(wanted)]);
        expect(total).toBe(1);
      });

      const BRANCHES: Array<[MemberActivityCoreType, string, Row]> = [
        ...(
          [
            'cashback_tracked',
            'cashback_approved',
            'reward',
            'invite_reward',
          ] as const
        ).flatMap((type): Array<[MemberActivityCoreType, string, Row]> => [
          [type, 'the member link alone', {}],
          [
            type,
            'the legacy link alone',
            { user_id: undefined, aff_sub1: `user_id:${MEMBER_HEX}` },
          ],
        ]),
        [
          'cashback_approved',
          'the status "paid"',
          { conversion_status: 'paid' },
        ],
        [
          'cashback_approved',
          'a status with spaces and capitals',
          { conversion_status: '  PAID  ' },
        ],
        [
          'reward',
          'a quest prize alone',
          { offer_name: QUEST_REWARD_OFFER_NAME },
        ],
        [
          'reward',
          'the synthetic flag alone',
          {
            offer_name: 'Synthetic Admin Reward',
            quest_synthetic_reward: true,
          },
        ],
      ];
      it.each(BRANCHES)(
        '%s keeps a row through %s',
        async (type, _what, over) => {
          const row = eventRow(type, 1, T(1), over);
          await store(type, row);
          const { rows, total } = await read(ask(type));
          expect(idsOf(rows)).toEqual([hex(row)]);
          expect(total).toBe(1);
        },
      );

      it("a purchase leaves out another member's legacy link", async () => {
        const wanted = eventRow('cashback_tracked', 1, T(1));
        await store(
          'cashback_tracked',
          wanted,
          eventRow('cashback_tracked', 2, T(2), {
            user_id: undefined,
            aff_sub1: `user_id:${OTHER_HEX}`,
          }),
        );
        const { rows, total } = await read(ask('cashback_tracked'));
        expect(idsOf(rows)).toEqual([hex(wanted)]);
        expect(total).toBe(1);
      });
    });

    describe("the friends read under the admin's markets", () => {
      const thai = () => eventRow('invite_joined', 1, T(1));
      const vietnamese = () =>
        eventRow('invite_joined', 2, T(2), { market: 'VN' });
      const noMarket = () =>
        eventRow('invite_joined', 3, T(3), { market: undefined });
      const nullMarket = () =>
        eventRow('invite_joined', 4, T(4), { market: null });
      const cases: Array<[string, AdminCountrySet, Row[]]> = [
        ['head office reads the Thailand friends only', 'all', [thai()]],
        ['a Thailand admin reads them', ['TH'], [thai()]],
        ['a Vietnam admin reads none', ['VN'], []],
        [
          'an admin of Vietnam then Thailand reads the Thailand friends only',
          ['VN', 'TH'],
          [thai()],
        ],
        ['an admin with no market reads none', [], []],
      ];
      it.each(cases)('%s', async (_what, countrySet, wanted) => {
        await harness.store(
          'users',
          thai(),
          vietnamese(),
          noMarket(),
          nullMarket(),
        );
        const { rows, total } = await read(
          ask('invite_joined', { countrySet }),
        );
        expect(idsOf(rows)).toEqual(wanted.map(hex));
        expect(total).toBe(wanted.length);
      });
    });

    describe("a purchase's amount with a fee rate", () => {
      // The read takes the Max cap start dates from the environment at each
      // call: unset, so no machine's settings decide an amount here.
      const SWITCHES = [
        'MAX_CAP_ENFORCE_FROM',
        'UPSIZE_MAX_CAP_ENFORCE_FROM',
      ] as const;
      const saved: Partial<Record<(typeof SWITCHES)[number], string>> = {};
      beforeEach(() => {
        for (const key of SWITCHES) {
          saved[key] = process.env[key];
          delete process.env[key];
        }
      });
      afterEach(() => {
        for (const key of SWITCHES) {
          if (saved[key] === undefined) delete process.env[key];
          else process.env[key] = saved[key];
        }
      });
      const purchase = (n: number, over: Row) =>
        eventRow('cashback_tracked', n, T(n), over);
      const amountOf = async (row: Row) => {
        const rows = await timeline().eventRows(
          ask('cashback_tracked', { search: hex(row) }),
          10,
          FEE,
        );
        expect(idsOf(rows)).toEqual([hex(row)]);
        return rows[0].payoutNew;
      };

      it('takes the Max cap of its own shop row, after the fee', async () => {
        await harness.store(
          'offers',
          offerRow(1, { offer_id: 701, source: 'involve', max_cap: 80 }),
        );
        const row = purchase(1, {});
        await harness.store('conversions', row);
        expect(await amountOf(row)).toBe(80);
      });

      it('keeps a purchase whose shop has no row, at the global cap', async () => {
        const row = purchase(1, { offer_id: 799 });
        await harness.store('conversions', row);
        expect(await amountOf(row)).toBe(90);
      });

      it("joins its own network's row, even when another network's comes first", async () => {
        await harness.store(
          'offers',
          offerRow(1, { offer_id: 701, source: 'accesstrade', max_cap: 7 }),
          offerRow(2, { offer_id: 701, source: 'involve', max_cap: 80 }),
        );
        const involve = purchase(1, {});
        const accesstrade = purchase(2, { source: 'accesstrade' });
        const otherId = purchase(3, { source: 'accesstrade', offer_id: 702 });
        await harness.store('conversions', involve, accesstrade, otherId);
        expect(await amountOf(involve)).toBe(80);
        expect(await amountOf(accesstrade)).toBe(7);
        expect(await amountOf(otherId)).toBe(90);
      });

      it('takes the first stored row of a shop stored twice, once', async () => {
        const firstSource =
          harness.supportsDuplicateOfferIdentity === false
            ? undefined
            : 'involve';
        await harness.store(
          'offers',
          offerRow(1, {
            offer_id: 701,
            ...(firstSource ? { source: firstSource } : {}),
            max_cap: 80,
          }),
          offerRow(2, { offer_id: 701, source: 'involve', max_cap: 60 }),
        );
        const row = purchase(1, {});
        await harness.store('conversions', row);
        expect(await amountOf(row)).toBe(80);
      });

      it('reads a shop row with no network, and a purchase with none, as Involve', async () => {
        await harness.store(
          'offers',
          offerRow(1, { offer_id: 703, max_cap: 30 }),
        );
        const involve = purchase(1, { offer_id: 703 });
        const noSource = purchase(2, { offer_id: 703, source: undefined });
        const accesstrade = purchase(3, {
          offer_id: 703,
          source: 'accesstrade',
        });
        await harness.store('conversions', involve, noSource, accesstrade);
        expect(await amountOf(involve)).toBe(30);
        expect(await amountOf(noSource)).toBe(30);
        expect(await amountOf(accesstrade)).toBe(90);
      });

      it('reads a fee rate stored as text as numbers', async () => {
        const row = purchase(1, { offer_id: 799 });
        await harness.store('conversions', row);
        const rows = await timeline().eventRows(ask('cashback_tracked'), 10, {
          system: '10',
          max_cap: '400',
        });
        expect(rows.map((each) => each.payoutNew)).toEqual([90]);
      });

      it('has no amount without a fee rate', async () => {
        await harness.store(
          'offers',
          offerRow(1, { offer_id: 701, source: 'involve', max_cap: 80 }),
        );
        const row = purchase(1, {});
        await harness.store('conversions', row);
        const rows = await timeline().eventRows(
          ask('cashback_tracked'),
          10,
          null,
        );
        expectExactPortRow(rows[0], keysOf('cashback_tracked', row));
        expect(rows[0]).not.toHaveProperty('payoutNew');
      });

      it('pays a quest prize in full', async () => {
        const prize = eventRow('reward', 1, T(1), { payout: 30 });
        await harness.store('conversions', prize);
        const rows = await timeline().eventRows(ask('reward'), 10, FEE);
        expect(rows.map((each) => each.payoutNew)).toEqual([30]);
      });
    });

    describeMemberMessagesPortContract(name, () => harness);
  });
}

export type MemberMessagesContractHarness = Pick<
  MemberActivityContractHarness,
  'messages' | 'brokenMessages' | 'reset' | 'store' | 'supportsTextUserId'
>;

export function describeMemberMessagesPortContract(
  name: string,
  harnessOf: () => MemberMessagesContractHarness,
): void {
  describe(`MemberMessagesPort (${name})`, () => {
    const harness = harnessOf();
    const messages = () => harness.messages();
    const page = (
      over: Partial<MemberMessagesPageQuery> = {},
    ): MemberMessagesPageQuery => ({
      memberId: MEMBER_HEX,
      channel: null,
      page: 1,
      limit: 50,
      ...over,
    });

    beforeEach(async () => {
      await harness.reset();
    });

    it("lists the member's rows on the four channels, newest first, the higher id first at one time, a row with no time last", async () => {
      const email = delivery(1);
      const push = delivery(2, { channel: 'push' });
      const line = delivery(3, { channel: 'line', createdAt: T(10, 3000) });
      const inApp = delivery(4, {
        channel: 'in_app',
        createdAt: T(10, 3000),
      });
      const noTime = delivery(5, { createdAt: undefined });
      const capSlot = delivery(6, { channel: 'promo_push_cap' });
      const others = delivery(7, { user_id: OTHER });
      const rowsToStore = [
        email,
        push,
        line,
        inApp,
        noTime,
        capSlot,
        others,
        ...(harness.supportsTextUserId === false
          ? []
          : [delivery(8, { user_id: MEMBER_HEX })]),
      ].map(stripUndefined);
      await harness.store('deliveries', ...rowsToStore);
      const rows = await messages().messageRows(page());
      expect(idsOf(rows)).toEqual([
        hex(inApp),
        hex(line),
        hex(push),
        hex(email),
        hex(noTime),
      ]);
      await expect(
        messages().countMessages({ memberId: MEMBER_HEX, channel: null }),
      ).resolves.toBe(5);
    });

    it.each(['email', 'push', 'line', 'in_app'] as const)(
      'reads the channel %s alone',
      async (channel) => {
        const wanted = delivery(1, { channel });
        const elsewhere = delivery(2, {
          channel: channel === 'email' ? 'push' : 'email',
        });
        await harness.store('deliveries', wanted, elsewhere);
        const rows = await messages().messageRows({ ...page(), channel });
        expect(idsOf(rows)).toEqual([hex(wanted)]);
        await expect(
          messages().countMessages({ memberId: MEMBER_HEX, channel }),
        ).resolves.toBe(1);
        const all = await messages().messageRows(page());
        expect(idsOf(all)).toContain(hex(wanted));
      },
    );

    it('slices a page and counts every row on it', async () => {
      const rows = [1, 2, 3, 4, 5].map((n) => delivery(n));
      await harness.store('deliveries', ...rows);
      const second = await messages().messageRows({
        ...page(),
        page: 2,
        limit: 2,
      });
      expect(idsOf(second)).toEqual([hex(rows[2]), hex(rows[1])]);
      const past = await messages().messageRows({
        ...page(),
        page: 4,
        limit: 2,
      });
      expect(past).toEqual([]);
      await expect(
        messages().countMessages({ memberId: MEMBER_HEX, channel: null }),
      ).resolves.toBe(5);
    });

    it('returns exactly the projected fields, the id as text, never the private ones', async () => {
      const full = delivery(1, {
        provider_error_kind: 'rate_limited',
        provider_outcome: { delivered_at: T(10, 9000) },
      });
      await harness.store('deliveries', full);
      const [row] = await messages().messageRows(page());
      expectExactPortRow(row, [
        '_id',
        ...Object.keys(full).filter((key) => MESSAGE_FIELDS.includes(key)),
      ]);
      expect(row._id).toBe(hex(full));
      expect(row).toMatchObject({
        provider_outcome: { delivered_at: T(10, 9000) },
      });
    });

    it('rejects both reads on a store that is down', async () => {
      const broken = harness.brokenMessages();
      await expect(broken.messageRows(page())).rejects.toThrow();
      await expect(
        broken.countMessages({ memberId: MEMBER_HEX, channel: 'email' }),
      ).rejects.toThrow();
    });
  });
}

function stripUndefined(row: Row): Row {
  return Object.fromEntries(
    Object.entries(row).filter(([, value]) => value !== undefined),
  );
}
