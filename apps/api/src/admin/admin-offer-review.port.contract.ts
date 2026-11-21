import { Types } from 'mongoose';

import type {
  AdminOfferReviewPort,
  OfferApproval,
  OfferTermsKey,
} from './admin-offer-review.port';

/**
 * The contract every `AdminOfferReviewPort` adapter keeps (#6402 Part 42). In
 * CI the real MongoDB adapter runs it over in-memory models
 * (`admin-offer-review.port.contract.fake.spec.ts`); a real replica set runs
 * it with `npm run test:mongo`
 * (`admin-offer-review.port.contract.mongo.spec.ts`). Data is synthetic.
 *
 * - Every clause of every read and write has a decoy: a row that differs
 *   from the wanted rows in that clause alone, stored BEFORE them. A read or
 *   write by id stores a twin of its target (every field the same but the
 *   id, which sorts just below, and the partner ids the store holds unique)
 *   first, and a row above it, so a dropped id
 *   or one widened downward reaches the twin. An id no row has is probed
 *   between and below stored ids, so an id widened upward reaches a row.
 * - The approval's unanswered clause is written through both of its forms (a
 *   stored null and no field at all), and refused for a stored Yes and No.
 * - The terms read keeps a row through each value of its partner id list
 *   alone (a number, a stored null, no field), and has decoys below and
 *   above each text and id clause.
 * - Every read that is lean answers values as stored (a text where the schema
 *   says number, no default); every read that is not answers them as the
 *   schema reads them back. Rows are compared with their exact keys.
 * - Every method rejects on a store that is down, and none throws at once.
 */
export interface AdminOfferReviewContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminOfferReviewPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: OfferReviewStore, ...rows: Row[]): Promise<void>;
  /** Every row of a store as stored, read outside the port in the order stored, its ids as text at any depth. */
  stored(kind: OfferReviewStore): Promise<Row[]>;
  /**
   * A stored row as its schema reads it back: the schema's defaults for the
   * paths the row lacks, each value cast to its path's type, every other
   * stored field kept, its ids as text at any depth.
   */
  asRead(kind: 'offers' | 'fees', row: Row): Row;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminOfferReviewPort;
}

export type OfferReviewStore = 'offers' | 'fees' | 'shops' | 'terms';

type Row = Record<string, unknown>;

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** A programme's id, as the port takes and answers it. */
const offerKey = (n: number) => hexOf('6442a1', n);
const shopKey = (n: number) => hexOf('6442a2', n);
const versionKey = (n: number) => hexOf('6442a3', n);
const feeKey = (n: number) => hexOf('6442a4', n);
const brandKey = (n: number) => hexOf('6442a5', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const at = (iso: string) => new Date(`2026-11-${iso}Z`);
const SEEDED = at('01T05:00:00.000');
const REVIEWED = at('15T05:11:00.000');

/** A stored programme: every field the review methods read, and some they do not. */
function offer(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(offerKey(n)),
    offer_id: 7000 + n,
    merchant_id: 7000 + n,
    source: 'involve',
    offer_name: `Synthetic Programme ${n}`,
    offer_name_display: `Synthetic Display ${n}`,
    partner_display_name: `Synthetic Partner ${n}`,
    countries_iso: ['TH'],
    countries: 'Thailand',
    status: 'pending_review',
    disabled: false,
    cashback_allowed: true,
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
    product_type: [{ name: 'Synthetic Type', commission: 2 }],
    upsize_special_commission: 4,
    upsize_product_types: [{ name: 'Synthetic Upsize', commission: 5 }],
    tracking_link: `https://shop.example.invalid/${n}`,
    extra_store: true,
    rejection_reason: 'Synthetic earlier reason',
    brand_id: oid(brandKey(n)),
    synthetic_unnamed: `Stored only ${n}`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
}

/**
 * The same programme under another id: the twin a dropped or widened id
 * reaches. Its partner ids differ too, as the store holds `{ source,
 * offer_id }` unique; no method of this port filters on them.
 */
const twinOf = (row: Row, n: number): Row => ({
  ...row,
  _id: oid(offerKey(n)),
  offer_id: 7000 + n,
  merchant_id: 7000 + n,
});

/** One Shopee Xtra shop linked to programme `of`. */
function shop(n: number, of: number, overrides: Row = {}): Row {
  return {
    _id: oid(shopKey(n)),
    source: 'involve_shopeextra',
    shopId: 900 + n,
    marketplace: 'shopee',
    shopName: `Synthetic Shop ${n}`,
    shopLink: `https://shop.example.invalid/s/${n}`,
    trackingLink: `https://track.example.invalid/s/${n}`,
    country: 'TH',
    offerId: oid(offerKey(of)),
    cashbackRate: 2,
    commissionRateRaw: '4%',
    active: true,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...overrides,
  };
}

/** One terms version of programme 1 (Involve, partner id 7001). */
function version(n: number, effective: unknown, overrides: Row = {}): Row {
  return {
    _id: oid(versionKey(n)),
    scope: 'offer',
    offer_source: 'involve',
    offer_id: 7001,
    offer_ref: oid(offerKey(1)),
    effective_from: effective,
    before: { max_cap: 100, member_rate: 3, cap_currency: 'THB' },
    after: { max_cap: 120 + n, member_rate: 3, cap_currency: 'THB' },
    actor_id: 'seed-admin',
    actor_label: 'seed-admin@example.invalid',
    actor_role: 'superadmin',
    recorded_at: SEEDED,
    ...overrides,
  };
}

/** One Fee Structure row. */
function fee(n: number, overrides: Row = {}): Row {
  return {
    _id: oid(feeKey(n)),
    system: 30,
    store: 10,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    ...overrides,
  };
}

/** A value with every ObjectId turned into its text, at any depth. */
function textIds(value: unknown): unknown {
  if (value instanceof Types.ObjectId) return value.toHexString();
  if (value instanceof Date || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => textIds(item));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, textIds(item)]),
  );
}

/** A stored row as a lean read answers it: as stored, its ids as text. */
const asRow = (row: Row): Row => textIds(row) as Row;

/** `_id` and the named fields the row stores, as a lean select answers them. */
function picked(row: Row, fields: readonly string[]): Row {
  return Object.fromEntries(
    Object.entries(asRow(row)).filter(
      ([key]) => key === '_id' || fields.includes(key),
    ),
  );
}

const MARKET_FIELDS = ['countries_iso', 'countries'] as const;
const MEMBER_RATE_FIELDS = [
  'source',
  'offer_id',
  'offer_name',
  'offer_name_display',
  'commission_store',
  'commissions',
  'product_type',
  'upsize_special_commission',
  'upsize_product_types',
  'countries',
  'countries_iso',
] as const;
const TERMS_FIELDS = ['source', 'offer_id', 'countries', 'countries_iso'];
const SHOP_FIELDS = ['shopId', 'shopName', 'cashbackRate', 'commissionRateRaw'];

type ByIdRead = [
  string,
  (port: AdminOfferReviewPort, id: string) => Promise<unknown>,
  readonly string[] | 'every field',
];
const BY_ID_READS: readonly ByIdRead[] = [
  ['offerMarkets', (p, id) => p.offerMarkets(id), MARKET_FIELDS],
  ['offerToReview', (p, id) => p.offerToReview(id), 'every field'],
  ['memberRateOffer', (p, id) => p.memberRateOffer(id), MEMBER_RATE_FIELDS],
  ['termsHistoryOffer', (p, id) => p.termsHistoryOffer(id), TERMS_FIELDS],
];

const answerOf = (row: Row, fields: ByIdRead[2]) =>
  fields === 'every field' ? asRow(row) : picked(row, fields);

const APPROVAL: OfferApproval = {
  reviewed_by: 'synthetic-approver',
  reviewed_at: REVIEWED,
  offer_name: 'Synthetic Filled Name',
  offer_name_display: 'Synthetic Filled Display',
};

const KEY: OfferTermsKey = {
  offerSource: 'involve',
  offerIds: [7001],
  offerRef: offerKey(1),
};

/** The broken port's calls, one per method. */
const EVERY_METHOD: ReadonlyArray<
  [string, (port: AdminOfferReviewPort) => Promise<unknown>]
> = [
  ['offerMarkets', (p) => p.offerMarkets(offerKey(1))],
  [
    'changeOfferMarket',
    (p) => p.changeOfferMarket(offerKey(1), { op: 'add', market: 'SG' }),
  ],
  ['offerToReview', (p) => p.offerToReview(offerKey(1))],
  ['approveOffer', (p) => p.approveOffer(offerKey(1), APPROVAL)],
  [
    'approveOffer with an answer',
    (p) => p.approveOffer(offerKey(1), { ...APPROVAL, cashback_allowed: true }),
  ],
  [
    'rejectOffer',
    (p) =>
      p.rejectOffer(offerKey(1), {
        reviewed_by: 'synthetic-approver',
        reviewed_at: REVIEWED,
        rejection_reason: 'Synthetic reason',
      }),
  ],
  ['memberRateOffer', (p) => p.memberRateOffer(offerKey(1))],
  ['activeXtraShops', (p) => p.activeXtraShops(offerKey(1))],
  ['feeStructure', (p) => p.feeStructure()],
  ['termsHistoryOffer', (p) => p.termsHistoryOffer(offerKey(1))],
  ['offerTermsVersions', (p) => p.offerTermsVersions(KEY)],
];

/** Runs a call, failing the test (by name) if it throws at once; answers what it returned. */
function called<T>(call: () => Promise<T>): Promise<T> {
  let answer: Promise<T> | undefined;
  expect(() => {
    answer = call();
  }).not.toThrow();
  void Promise.resolve(answer).catch(() => undefined);
  return answer as Promise<T>;
}

/** A stored row without its `updatedAt`, after checking a write stamped it. */
function stampedRest(row: Row | undefined): Row {
  expect(row).toBeDefined();
  const { updatedAt, ...rest } = row as Row;
  expect(updatedAt).toBeInstanceOf(Date);
  expect((updatedAt as Date).getTime()).toBeGreaterThan(SEEDED.getTime());
  return rest;
}

/** A row as a lean read gives it, without `updatedAt`. */
function restOf(row: Row): Row {
  const { updatedAt: _stamp, ...rest } = asRow(row);
  void _stamp;
  return rest;
}

export function describeAdminOfferReviewPortContract(
  name: string,
  harness: () => AdminOfferReviewContractHarness,
): void {
  describe(`AdminOfferReviewPort contract: ${name}`, () => {
    let h: AdminOfferReviewContractHarness;
    let port: AdminOfferReviewPort;

    beforeAll(() => {
      h = harness();
    });

    beforeEach(async () => {
      await h.reset();
      port = h.port();
    });

    // =======================================================================
    // The four reads of one programme by its id
    // =======================================================================
    describe.each(BY_ID_READS)('%s', (_method, read, fields) => {
      it('answers the programme of the id, the fields it reads as stored, its ids as text, past a twin stored first', async () => {
        const target = offer(21);
        await h.store('offers', twinOf(target, 20), target, offer(22));
        await expect(read(port, offerKey(21))).resolves.toStrictEqual(
          answerOf(target, fields),
        );
      });

      it('answers each field as stored: no default filled in, no value cast, a field the row lacks absent', async () => {
        const target = offer(31, {
          offer_id: '7031',
          countries: 42,
          countries_iso: ['TH', 7, null],
          commission_store: '3',
          offer_name_display: 99,
          upsize_special_commission: undefined,
          status: undefined,
          brand_id: undefined,
        });
        for (const key of Object.keys(target)) {
          if (target[key] === undefined) delete target[key];
        }
        await h.store('offers', target);
        await expect(read(port, offerKey(31))).resolves.toStrictEqual(
          answerOf(target, fields),
        );
      });

      it('answers null for an id no programme has, between and below stored ids', async () => {
        await h.store('offers', offer(41), offer(43));
        await expect(read(port, offerKey(42))).resolves.toBeNull();
        await expect(read(port, offerKey(40))).resolves.toBeNull();
      });

      it('takes the id in either case', async () => {
        const target = offer(51);
        await h.store('offers', twinOf(target, 50), target);
        await expect(
          read(port, offerKey(51).toUpperCase()),
        ).resolves.toStrictEqual(answerOf(target, fields));
      });

      it('rejects an id that cannot be a programme id, and does not throw at once', async () => {
        await h.store('offers', offer(61));
        await expect(
          called(() => read(port, 'not-an-id')),
        ).rejects.toBeDefined();
      });
    });

    // =======================================================================
    // changeOfferMarket
    // =======================================================================
    describe('changeOfferMarket', () => {
      /** Stores a twin, the target and a row above; changes the target; answers what it reads after. */
      async function change(target: Row, op: 'add' | 'remove', market: string) {
        await h.store('offers', twinOf(target, 70), target, offer(72));
        const before = await h.stored('offers');
        const answer = await port.changeOfferMarket(offerKey(71), {
          op,
          market,
        });
        const after = await h.stored('offers');
        expect(after.filter((row) => row._id !== offerKey(71))).toStrictEqual(
          before.filter((row) => row._id !== offerKey(71)),
        );
        return {
          answer,
          written: after.find((row) => row._id === offerKey(71)),
        };
      }

      it.each([
        [
          'adds a market at the end of the list',
          ['TH', 'VN'],
          'SG',
          ['TH', 'VN', 'SG'],
        ],
        [
          'adds no second copy of a market the list holds',
          ['TH', 'SG'],
          'SG',
          ['TH', 'SG'],
        ],
        [
          'keeps the stored values of other types beside an added market',
          ['TH', 42, null],
          'SG',
          ['TH', 42, null, 'SG'],
        ],
        ['adds a market that differs only in case', ['sg'], 'SG', ['sg', 'SG']],
      ])(
        'add: %s, stamps updatedAt, changes no other field, and answers the list as written',
        async (_case, stored, market, written) => {
          const target = offer(71, { countries_iso: stored });
          const result = await change(target, 'add', market);
          expect(stampedRest(result.written)).toStrictEqual(
            restOf({ ...target, countries_iso: written }),
          );
          expect(result.answer).toStrictEqual({
            _id: offerKey(71),
            countries_iso: written,
          });
        },
      );

      it('add: starts a list a programme lacks', async () => {
        const target = offer(71, { countries_iso: undefined });
        delete target.countries_iso;
        const result = await change(target, 'add', 'SG');
        expect(stampedRest(result.written)).toStrictEqual(
          restOf({ ...target, countries_iso: ['SG'] }),
        );
        expect(result.answer).toStrictEqual({
          _id: offerKey(71),
          countries_iso: ['SG'],
        });
      });

      it.each([
        ['removes every copy of the market', ['TH', 'SG', 'TH'], 'TH', ['SG']],
        ['removes nothing the list lacks', ['TH', 'VN'], 'SG', ['TH', 'VN']],
        [
          'removes only the exact text, not another case',
          ['sg', 'SG'],
          'SG',
          ['sg'],
        ],
        [
          'keeps the stored values of other types',
          ['SG', 42, null],
          'SG',
          [42, null],
        ],
      ])(
        'remove: %s, stamps updatedAt, changes no other field, and answers the list as written',
        async (_case, stored, market, written) => {
          const target = offer(71, { countries_iso: stored });
          const result = await change(target, 'remove', market);
          expect(stampedRest(result.written)).toStrictEqual(
            restOf({ ...target, countries_iso: written }),
          );
          expect(result.answer).toStrictEqual({
            _id: offerKey(71),
            countries_iso: written,
          });
        },
      );

      it('remove: leaves a programme without a list without one, and answers its id alone', async () => {
        const target = offer(71);
        delete target.countries_iso;
        const result = await change(target, 'remove', 'SG');
        expect(stampedRest(result.written)).toStrictEqual(restOf(target));
        expect(result.answer).toStrictEqual({ _id: offerKey(71) });
      });

      it.each([
        ['add', 'a stored null', null],
        ['remove', 'a stored null', null],
        ['add', 'a stored text', 'TH'],
        ['remove', 'a stored text', 'TH'],
      ] as const)(
        '%s: rejects for %s in place of a list, and writes nothing',
        async (op, _case, value) => {
          await h.store(
            'offers',
            twinOf(offer(71), 70),
            offer(71, { countries_iso: value }),
          );
          const before = await h.stored('offers');
          await expect(
            port.changeOfferMarket(offerKey(71), { op, market: 'SG' }),
          ).rejects.toBeDefined();
          await expect(h.stored('offers')).resolves.toStrictEqual(before);
        },
      );

      it.each(['add', 'remove'] as const)(
        '%s: answers null and writes nothing for an id no programme has, between and below stored ids',
        async (op) => {
          await h.store(
            'offers',
            offer(81, { countries_iso: ['SG'] }),
            offer(83, { countries_iso: ['SG'] }),
          );
          const before = await h.stored('offers');
          for (const n of [82, 80]) {
            await expect(
              port.changeOfferMarket(offerKey(n), { op, market: 'SG' }),
            ).resolves.toBeNull();
          }
          await expect(h.stored('offers')).resolves.toStrictEqual(before);
        },
      );

      it('takes the id in either case', async () => {
        await h.store('offers', offer(91));
        await expect(
          port.changeOfferMarket(offerKey(91).toUpperCase(), {
            op: 'add',
            market: 'SG',
          }),
        ).resolves.toStrictEqual({
          _id: offerKey(91),
          countries_iso: ['TH', 'SG'],
        });
      });

      it('rejects an id that cannot be a programme id, writes nothing, and does not throw at once', async () => {
        await h.store('offers', offer(92));
        const before = await h.stored('offers');
        await expect(
          called(() =>
            port.changeOfferMarket('not-an-id', { op: 'add', market: 'SG' }),
          ),
        ).rejects.toBeDefined();
        await expect(h.stored('offers')).resolves.toStrictEqual(before);
      });
    });

    // =======================================================================
    // approveOffer
    // =======================================================================
    describe('approveOffer', () => {
      /** The stored programme an approval leaves. */
      const approved = (target: Row, approval: OfferApproval): Row => {
        const { rejection_reason: _gone, ...rest } = target;
        void _gone;
        return {
          ...rest,
          status: 'approved',
          reviewed_by: approval.reviewed_by,
          reviewed_at: approval.reviewed_at,
          ...(approval.offer_name !== undefined
            ? { offer_name: approval.offer_name }
            : {}),
          ...(approval.offer_name_display !== undefined
            ? { offer_name_display: approval.offer_name_display }
            : {}),
          ...(approval.cashback_allowed !== undefined
            ? { cashback_allowed: approval.cashback_allowed }
            : {}),
        };
      };

      async function approve(
        stored: Row[],
        n: number,
        approval: OfferApproval,
      ) {
        await h.store('offers', ...stored);
        const before = await h.stored('offers');
        const answer = await port.approveOffer(offerKey(n), approval);
        const after = await h.stored('offers');
        return { before, answer, after };
      }

      it('approves the programme: sets the status, the reviewer, the time and the names, removes the rejection reason, stamps updatedAt, and answers it as the schema reads it back', async () => {
        const target = offer(111, { status: 'rejected' });
        const run = await approve(
          [twinOf(target, 110), target, offer(112)],
          111,
          APPROVAL,
        );
        const written = run.after.find((row) => row._id === offerKey(111));
        expect(stampedRest(written)).toStrictEqual(
          restOf(approved(target, APPROVAL)),
        );
        expect(run.after.filter((row) => row !== written)).toStrictEqual(
          run.before.filter((row) => row._id !== offerKey(111)),
        );
        expect(run.answer).toStrictEqual(h.asRead('offers', written as Row));
      });

      it('writes a name only when the approval gives one, and the schema reads back the rest', async () => {
        const target = offer(121, { cashback_allowed: false });
        delete target.status;
        const bare = {
          reviewed_by: 'synthetic-approver',
          reviewed_at: REVIEWED,
        };
        const run = await approve([twinOf(target, 120), target], 121, bare);
        const written = run.after.find((row) => row._id === offerKey(121));
        expect(stampedRest(written)).toStrictEqual(
          restOf(approved(target, bare)),
        );
        expect(run.answer).toStrictEqual(h.asRead('offers', written as Row));
      });

      it.each([
        ['a stored Yes', true],
        ['a stored No', false],
        ['a stored null', null],
        ['no stored answer', undefined],
      ])(
        'without an answer, approves a programme with %s and leaves the answer as stored',
        async (_case, stored) => {
          const target = offer(131, { cashback_allowed: stored });
          if (stored === undefined) delete target.cashback_allowed;
          const run = await approve(
            [twinOf(target, 130), target],
            131,
            APPROVAL,
          );
          const written = run.after.find((row) => row._id === offerKey(131));
          expect(stampedRest(written)).toStrictEqual(
            restOf(approved(target, APPROVAL)),
          );
          expect(run.answer).not.toBeNull();
        },
      );

      it.each([
        ['a stored null', null],
        ['no stored answer', undefined],
      ])(
        'with an answer, approves a programme with %s, saving the answer, past an unanswered twin stored first',
        async (_case, stored) => {
          const target = offer(141, { cashback_allowed: stored });
          if (stored === undefined) delete target.cashback_allowed;
          const approval = { ...APPROVAL, cashback_allowed: false };
          const run = await approve(
            [
              twinOf(target, 140),
              target,
              offer(142, { cashback_allowed: null }),
            ],
            141,
            approval,
          );
          const written = run.after.find((row) => row._id === offerKey(141));
          expect(stampedRest(written)).toStrictEqual(
            restOf(approved(target, approval)),
          );
          expect(run.after.filter((row) => row !== written)).toStrictEqual(
            run.before.filter((row) => row._id !== offerKey(141)),
          );
          expect(run.answer).toStrictEqual(h.asRead('offers', written as Row));
        },
      );

      it.each([
        ['a stored Yes', true],
        ['a stored No', false],
      ])(
        'with an answer, answers null and writes nothing for a programme with %s, past an unanswered twin stored first',
        async (_case, stored) => {
          const target = offer(151, { cashback_allowed: stored });
          const run = await approve(
            [
              twinOf({ ...target, cashback_allowed: null }, 150),
              target,
              offer(152, { cashback_allowed: null }),
            ],
            151,
            { ...APPROVAL, cashback_allowed: true },
          );
          expect(run.answer).toBeNull();
          expect(run.after).toStrictEqual(run.before);
        },
      );

      it.each([
        ['without an answer', APPROVAL],
        ['with an answer', { ...APPROVAL, cashback_allowed: true }],
      ])(
        '%s, answers null and writes nothing for an id no programme has, between and below stored ids',
        async (_case, approval) => {
          await h.store(
            'offers',
            offer(161, { cashback_allowed: null }),
            offer(163, { cashback_allowed: null }),
          );
          const before = await h.stored('offers');
          for (const n of [162, 160]) {
            await expect(
              port.approveOffer(offerKey(n), approval),
            ).resolves.toBeNull();
          }
          await expect(h.stored('offers')).resolves.toStrictEqual(before);
        },
      );

      it.each([
        ['without an answer', APPROVAL],
        ['with an answer', { ...APPROVAL, cashback_allowed: true }],
      ])('%s, takes the id in either case', async (_case, approval) => {
        await h.store('offers', offer(171, { cashback_allowed: null }));
        const answer = await port.approveOffer(
          offerKey(171).toUpperCase(),
          approval,
        );
        expect(answer).toMatchObject({
          _id: offerKey(171),
          status: 'approved',
        });
      });

      it('rejects an id that cannot be a programme id, writes nothing, and does not throw at once', async () => {
        await h.store('offers', offer(181, { cashback_allowed: null }));
        const before = await h.stored('offers');
        for (const approval of [
          APPROVAL,
          { ...APPROVAL, cashback_allowed: true },
        ]) {
          await expect(
            called(() => port.approveOffer('not-an-id', approval)),
          ).rejects.toBeDefined();
        }
        await expect(h.stored('offers')).resolves.toStrictEqual(before);
      });
    });

    // =======================================================================
    // rejectOffer
    // =======================================================================
    describe('rejectOffer', () => {
      const REJECTION = {
        reviewed_by: 'synthetic-rejecter',
        reviewed_at: REVIEWED,
        rejection_reason: 'Synthetic rejection reason',
      };

      it('rejects the programme: sets the status, takes it off the extra store, sets the reviewer, the time and the reason, stamps updatedAt, and answers it as the schema reads it back', async () => {
        const target = offer(211, { status: 'approved', extra_store: true });
        delete target.rejection_reason;
        await h.store('offers', twinOf(target, 210), target, offer(212));
        const before = await h.stored('offers');
        const answer = await port.rejectOffer(offerKey(211), REJECTION);
        const after = await h.stored('offers');
        const written = after.find((row) => row._id === offerKey(211));
        expect(stampedRest(written)).toStrictEqual(
          restOf({
            ...target,
            status: 'rejected',
            extra_store: false,
            reviewed_by: REJECTION.reviewed_by,
            reviewed_at: REJECTION.reviewed_at,
            rejection_reason: REJECTION.rejection_reason,
          }),
        );
        expect(after.filter((row) => row !== written)).toStrictEqual(
          before.filter((row) => row._id !== offerKey(211)),
        );
        expect(answer).toStrictEqual(h.asRead('offers', written as Row));
      });

      it('answers null and writes nothing for an id no programme has, between and below stored ids', async () => {
        await h.store('offers', offer(221), offer(223));
        const before = await h.stored('offers');
        for (const n of [222, 220]) {
          await expect(
            port.rejectOffer(offerKey(n), REJECTION),
          ).resolves.toBeNull();
        }
        await expect(h.stored('offers')).resolves.toStrictEqual(before);
      });

      it('takes the id in either case', async () => {
        await h.store('offers', offer(231));
        await expect(
          port.rejectOffer(offerKey(231).toUpperCase(), REJECTION),
        ).resolves.toMatchObject({ _id: offerKey(231), status: 'rejected' });
      });

      it('rejects an id that cannot be a programme id, writes nothing, and does not throw at once', async () => {
        await h.store('offers', offer(241));
        const before = await h.stored('offers');
        await expect(
          called(() => port.rejectOffer('not-an-id', REJECTION)),
        ).rejects.toBeDefined();
        await expect(h.stored('offers')).resolves.toStrictEqual(before);
      });
    });

    // =======================================================================
    // activeXtraShops
    // =======================================================================
    describe('activeXtraShops', () => {
      it("answers the programme's active Xtra shops in the order stored, each its id and four fields, past a decoy for each clause stored first", async () => {
        const sourceless = shop(10, 301);
        delete sourceless.source;
        const activeless = shop(11, 301);
        delete activeless.active;
        const wanted = [
          shop(9, 301, { cashbackRate: 9 }),
          shop(8, 301, { cashbackRate: 8 }),
        ];
        await h.store(
          'shops',
          shop(1, 300),
          shop(2, 302),
          shop(3, 301, { active: false }),
          shop(4, 301, { active: 'true' }),
          activeless,
          shop(5, 301, { source: 'involve_shopeextra_other' }),
          shop(6, 301, { source: 'involve_shopee' }),
          sourceless,
          shop(7, 301, { offerId: null }),
          ...wanted,
        );
        await expect(
          port.activeXtraShops(offerKey(301)),
        ).resolves.toStrictEqual(wanted.map((row) => picked(row, SHOP_FIELDS)));
      });

      it('answers each field as stored: no value cast, a field the shop lacks absent', async () => {
        const odd = shop(21, 311, { cashbackRate: '2.5', shopId: '921' });
        delete odd.commissionRateRaw;
        await h.store('shops', odd);
        await expect(
          port.activeXtraShops(offerKey(311)),
        ).resolves.toStrictEqual([picked(odd, SHOP_FIELDS)]);
      });

      it('answers an empty list for a programme no shop names, between and below stored ones', async () => {
        await h.store('shops', shop(31, 321), shop(32, 323));
        await expect(
          port.activeXtraShops(offerKey(322)),
        ).resolves.toStrictEqual([]);
        await expect(
          port.activeXtraShops(offerKey(320)),
        ).resolves.toStrictEqual([]);
      });

      it('takes the id in either case', async () => {
        await h.store('shops', shop(41, 331));
        await expect(
          port.activeXtraShops(offerKey(331).toUpperCase()),
        ).resolves.toStrictEqual([picked(shop(41, 331), SHOP_FIELDS)]);
      });

      it('rejects an id that cannot be a programme id, and does not throw at once', async () => {
        await expect(
          called(() => port.activeXtraShops('not-an-id')),
        ).rejects.toBeDefined();
      });
    });

    // =======================================================================
    // feeStructure
    // =======================================================================
    describe('feeStructure', () => {
      it('answers null when the store holds no Fee Structure', async () => {
        await expect(port.feeStructure()).resolves.toBeNull();
      });

      it('answers the first row stored, as its schema reads it back (a text number cast, the defaults filled in)', async () => {
        const first = fee(1, { system: '25' });
        await h.store(
          'fees',
          first,
          fee(0, { system: 20 }),
          fee(2, { system: 35 }),
        );
        await expect(port.feeStructure()).resolves.toStrictEqual(
          h.asRead('fees', first),
        );
      });

      it('answers a first row that stores no system, as its schema reads it back', async () => {
        const first = fee(3);
        delete first.system;
        await h.store('fees', first, fee(4, { system: 20 }));
        await expect(port.feeStructure()).resolves.toStrictEqual(
          h.asRead('fees', first),
        );
      });
    });

    // =======================================================================
    // offerTermsVersions
    // =======================================================================
    describe('offerTermsVersions', () => {
      const sansOfferId = (row: Row): Row => {
        const copy = { ...row };
        delete copy.offer_id;
        return copy;
      };

      it("answers the programme's versions, newest first and by id within one instant, past a decoy for each clause stored first", async () => {
        // Two pairs share an instant each: 4 and 5 are stored lower id first,
        // 7 and 6 higher id first. A store answers ties in the order stored
        // (the fake) or the reverse (MongoDB's index scan), so only the `_id`
        // tie-break puts the higher id first in both pairs on every store.
        const wanted = [
          version(4, at('04T00:00:00.000')),
          version(1, at('02T00:00:00.000')),
          version(5, at('04T00:00:00.000')),
          version(3, at('03T00:00:00.000')),
          version(7, at('01T12:00:00.000')),
          version(6, at('01T12:00:00.000')),
        ];
        await h.store(
          'terms',
          version(11, at('05T00:00:00.000'), { scope: 'fee_structure' }),
          version(12, at('05T00:00:00.000'), { scope: 'offers' }),
          version(13, at('05T00:00:00.000'), { offer_source: 'impact' }),
          version(14, at('05T00:00:00.000'), { offer_source: 'optimise' }),
          version(15, at('05T00:00:00.000'), { offer_id: 7000 }),
          version(16, at('05T00:00:00.000'), { offer_id: 7002 }),
          version(17, at('05T00:00:00.000'), { offer_id: '7001' }),
          version(18, at('05T00:00:00.000'), { offer_id: null }),
          sansOfferId(version(19, at('05T00:00:00.000'))),
          version(20, at('05T00:00:00.000'), { offer_ref: oid(offerKey(0)) }),
          version(21, at('05T00:00:00.000'), { offer_ref: oid(offerKey(2)) }),
          ...wanted,
        );
        await expect(port.offerTermsVersions(KEY)).resolves.toStrictEqual(
          [
            wanted[2],
            wanted[0],
            wanted[3],
            wanted[1],
            wanted[4],
            wanted[5],
          ].map(asRow),
        );
      });

      it('orders values of other types as the store orders types: a date, then a text, then a number, then none', async () => {
        const rows = [
          version(31, 7),
          version(32, '2026-11-03T06:00:00.000Z'),
          version(33, at('01T00:00:00.000')),
          version(34, null),
          version(35, 'not a date'),
          version(36, 9),
        ];
        await h.store('terms', ...rows);
        await expect(port.offerTermsVersions(KEY)).resolves.toStrictEqual(
          [rows[2], rows[4], rows[1], rows[5], rows[0], rows[3]].map(asRow),
        );
      });

      it('answers each field as stored: no value cast, no default, a field the version lacks absent', async () => {
        const odd = version(41, '2026-11-02T00:00:00.000Z', {
          actor_id: null,
          actor_label: 7,
          actor_role: 42,
          before: 'synthetic text',
        });
        delete odd.recorded_at;
        await h.store('terms', odd);
        await expect(port.offerTermsVersions(KEY)).resolves.toStrictEqual([
          asRow(odd),
        ]);
      });

      it('with no partner id, answers the versions that store null and those that store none, and not a number', async () => {
        const rows = [
          version(51, at('02T00:00:00.000'), { offer_id: 7001 }),
          version(52, at('03T00:00:00.000'), { offer_id: null }),
          sansOfferId(version(53, at('04T00:00:00.000'))),
          version(54, at('05T00:00:00.000'), { offer_id: 0 }),
        ];
        await h.store('terms', ...rows);
        await expect(
          port.offerTermsVersions({ ...KEY, offerIds: [null] }),
        ).resolves.toStrictEqual([rows[2], rows[1]].map(asRow));
      });

      it('with a number and null, answers a version through each value alone (the number, a stored null, no field), and no other number or text', async () => {
        const rows = [
          version(61, at('02T00:00:00.000'), { offer_id: 7000 }),
          version(62, at('02T00:00:00.000'), { offer_id: 7002 }),
          version(63, at('02T00:00:00.000'), { offer_id: '7001' }),
          version(64, at('03T00:00:00.000'), { offer_id: 7001 }),
          version(65, at('04T00:00:00.000'), { offer_id: null }),
          sansOfferId(version(66, at('05T00:00:00.000'))),
        ];
        await h.store('terms', ...rows);
        await expect(
          port.offerTermsVersions({ ...KEY, offerIds: [7001, null] }),
        ).resolves.toStrictEqual([rows[5], rows[4], rows[3]].map(asRow));
      });

      it('answers an empty list for a programme no version names, between and below stored ones', async () => {
        await h.store(
          'terms',
          version(71, at('02T00:00:00.000'), { offer_ref: oid(offerKey(3)) }),
          version(72, at('02T00:00:00.000'), { offer_ref: oid(offerKey(5)) }),
        );
        for (const n of [4, 2]) {
          await expect(
            port.offerTermsVersions({ ...KEY, offerRef: offerKey(n) }),
          ).resolves.toStrictEqual([]);
        }
      });

      it('takes the programme id in either case', async () => {
        const row = version(81, at('02T00:00:00.000'));
        await h.store('terms', row);
        await expect(
          port.offerTermsVersions({
            ...KEY,
            offerRef: offerKey(1).toUpperCase(),
          }),
        ).resolves.toStrictEqual([asRow(row)]);
      });

      it('rejects a programme id that cannot be one, and does not throw at once', async () => {
        await expect(
          called(() =>
            port.offerTermsVersions({ ...KEY, offerRef: 'not-an-id' }),
          ),
        ).rejects.toBeDefined();
      });
    });

    // =======================================================================
    // A store that is down
    // =======================================================================
    describe('a store that is down', () => {
      it.each(EVERY_METHOD)(
        '%s rejects, and does not throw at once or answer empty',
        async (_method, call) => {
          const broken = h.brokenPort();
          await expect(called(() => call(broken))).rejects.toBeDefined();
        },
      );
    });
  });
}
