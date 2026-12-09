import { Types } from 'mongoose';

import { DuplicateKeyError } from 'src/data-access/duplicate-key.error';
import type {
  TransactionPort,
  TransactionToken,
} from 'src/data-access/transaction.port';

import { OFFER_PROGRAMME_AUDIT_FIELDS } from './activity/offer-programme-activity';
import type {
  AdminOfferSavePort,
  OfferTermsVersionRecord,
  PartnerCurrencyAccept,
} from './admin-offer-save.port';

/**
 * The contract every `AdminOfferSavePort` adapter keeps (#6402 Part 43). In
 * CI the real MongoDB adapter runs it over in-memory models and the real
 * transaction adapter (`admin-offer-save.port.contract.fake.spec.ts`); a
 * real replica set runs it with `npm run test:mongo`
 * (`admin-offer-save.port.contract.mongo.spec.ts`). Data is synthetic.
 *
 * - Values keep their types: an id answers as the store's id and a date as a
 *   date, never as text (`typed` below compares each value with its type).
 * - Every read and write by id stores a twin of its target first (every
 *   field the same but the id, which sorts just below, and the partner ids
 *   the store holds unique) and a row above it, so a dropped id, or one
 *   widened either way, reaches another row. An id no row has is probed
 *   between and below stored ids.
 * - Every read answers exactly the fields it reads: the target stores every
 *   selected field and one no read selects. A lean read answers values as
 *   stored (a text where the schema says number, no default); a schema read
 *   answers the schema's defaults and casts, the edit read keeping an empty
 *   object as one and the other two leaving it out, as the document's JSON
 *   does.
 * - The partner currency accept has a decoy for each clause of its filter:
 *   the stored programme differs from what the check read in that clause
 *   alone, and nothing is written. A value the check read as missing matches
 *   a missing and a null field, and nothing else.
 * - A call that takes a token runs in its run: an in-run read sees the run's
 *   own write and a read without the token does not; a write with the token
 *   is gone when the run throws after it. A duplicate key inside a run
 *   rejects with `DuplicateKeyError` and spoils the token.
 * - Every method rejects on a store that is down, and none throws at once.
 */
export interface AdminOfferSaveContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): AdminOfferSavePort;
  /** A port over the same stores whose adapter has no terms history store. */
  portWithoutTerms(): AdminOfferSavePort;
  /** The transaction port over the same stores, for the runs a token comes from. */
  transactions(): TransactionPort;
  /** Empties every store. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port, in the order given. */
  store(kind: OfferSaveStore, ...rows: Row[]): Promise<void>;
  /** Every committed row of a store as stored, read outside the port, in the order stored. */
  stored(kind: OfferSaveStore): Promise<Row[]>;
  /**
   * A stored programme as the offer schema reads it back: the schema's
   * defaults for the paths the row lacks, each value cast to its path's
   * type, empty objects kept or left out as `minimize` says.
   */
  asRead(row: Row, options: { minimize: boolean }): Row;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): AdminOfferSavePort;
  /** Store id representation for 24-hex ids when comparing expected fixtures (defaults to ObjectId). */
  idOf?(hex: string): unknown;
  /** Predicate validating store-generated ids (defaults to ObjectId check). */
  isStoreId?(value: unknown): boolean;
}

export type OfferSaveStore = 'offers' | 'terms';

type Row = Record<string, unknown>;

const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** A programme's id, as the port takes it. */
const offerKey = (n: number) => hexOf('6443a1', n);
const brandKey = (n: number) => hexOf('6443a2', n);
const versionKey = (n: number) => hexOf('6443a3', n);
const oid = (hex: string) => new Types.ObjectId(hex);

const SEEDED = new Date('2026-11-01T05:00:00.000Z');
const HELD_SINCE = new Date('2026-11-02T05:00:00.000Z');
const EFFECTIVE = new Date('2026-11-15T05:11:00.000Z');

/** A stored programme: every field a read of this port selects, and one none does. */
function offer(n: number, overrides: Row = {}): Row {
  const row: Row = {
    _id: oid(offerKey(n)),
    offer_id: 7000 + n,
    merchant_id: 7000 + n,
    source: 'involve',
    offer_name: `Synthetic Programme ${n}`,
    offer_name_display: `Synthetic Display ${n}`,
    brand_id: oid(brandKey(n)),
    countries_iso: ['TH'],
    countries: 'Thailand',
    currency: 'THB',
    cap_currency: 'THB',
    max_cap: 100,
    upsize_max_cap: 20,
    status: 'approved',
    disabled: false,
    extra_store: false,
    partner_availability: 'available',
    cashback_allowed: true,
    commission_store: 3,
    commissions: [{ Commission: '5%' }],
    product_type: [{ name: 'Synthetic Type', commission: 2 }],
    upsize_special_commission: 4,
    upsize_product_types: [{ name: 'Synthetic Upsize', commission: 5 }],
    tracking_link: `https://shop.example.invalid/${n}`,
    merchant_domains: ['shop.example.invalid'],
    categories: `Synthetic Category ${n}`,
    fee_mode: 'auto',
    competitor_rates: [
      {
        platform: 'shopback',
        net_rate_percent: 2,
        as_of: '2026-11-01',
        caveat: 'none',
      },
    ],
    all_product_types: false,
    upsize_start_date: '2026-11-20',
    upsize_end_date: '2026-11-21',
    upsize_start_time: '10:00',
    upsize_end_time: '12:00',
    upsize_all_product_types: false,
    tracking_period_mode: 'auto',
    tracking_mode: 'auto',
    confirm_mode: 'auto',
    tracking_days: 7,
    confirm_days: 30,
    flow_type: 'three_step',
    tracking_subtitle: 'Synthetic tracking',
    confirm_subtitle: 'Synthetic confirm',
    custom_terms: 'Synthetic terms',
    note_to_user: 'Synthetic note',
    affiliate_network_id: 'involve_asia',
    deeplink_store_id: `synthetic-store-${n}`,
    shop_now_url: `https://shop.example.invalid/${n}/page`,
    policy_category_id: 'custom',
    partner_currency_held: { currency: 'USD', kept: 'THB', since: HELD_SINCE },
    synthetic_unnamed: `Stored only ${n}`,
    createdAt: SEEDED,
    updatedAt: SEEDED,
    __v: 0,
    ...overrides,
  };
  for (const key of Object.keys(row)) {
    if (row[key] === undefined) delete row[key];
  }
  return row;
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

/** One brand terms version, as `offerTermsVersionRecord` builds it. */
function version(n: number, overrides: Row = {}): OfferTermsVersionRecord {
  return {
    scope: 'offer',
    effective_from: EFFECTIVE,
    before: { max_cap: 100, member_rate: 3, cap_currency: 'THB' },
    after: { max_cap: 120 + n, member_rate: 3, cap_currency: 'THB' },
    actor_id: 'synthetic-admin',
    actor_label: 'synthetic-admin@example.invalid',
    actor_role: null,
    offer_ref: oid(offerKey(n)),
    offer_source: 'involve',
    offer_id: 7000 + n,
    ...overrides,
  };
}

/**
 * A value with each id and date marked with its type, at any depth, so a
 * comparison sees an id that became text, or a date that became a number.
 */
function typed(value: unknown): unknown {
  if (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  ) {
    return { $oid: (value as Types.ObjectId).toHexString() };
  }
  if (value instanceof Date) return { $date: value.toISOString() };
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((item) => typed(item));
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, typed(item)]),
  );
}

/** `_id` and the named fields the row stores, as a lean select answers them. */
function picked(row: Row, fields: readonly string[]): Row {
  return Object.fromEntries(
    Object.entries(row).filter(
      ([key]) => key === '_id' || fields.includes(key),
    ),
  );
}

const SOURCE = ['source'] as const;
const CAPS = ['currency', 'cap_currency', 'max_cap', 'upsize_max_cap'] as const;
const UPSIZE_CAP = ['upsize_max_cap', 'currency'] as const;
const HISTORY = [
  'brand_id',
  'offer_name',
  'offer_name_display',
  'currency',
  'countries',
  'countries_iso',
  ...OFFER_PROGRAMME_AUDIT_FIELDS,
] as const;
const SHOP_NOW = [
  'source',
  'offer_id',
  'merchant_id',
  'tracking_link',
  'merchant_domains',
] as const;
const GO_LIVE = [
  'status',
  'disabled',
  'extra_store',
  'partner_availability',
  'cashback_allowed',
  'countries',
  'countries_iso',
  'commission_store',
  'product_type',
  'source',
  'tracking_link',
] as const;
const MEMBER_RATES = [
  'source',
  'offer_id',
  'commission_store',
  'commissions',
  'product_type',
  'upsize_special_commission',
  'upsize_product_types',
] as const;
const CATEGORIES = ['categories'] as const;

type Fields = readonly string[] | 'every field';
function mapObjectIds(
  value: unknown,
  idOf?: (hex: string) => unknown,
): unknown {
  if (!idOf) return value;
  if (
    value !== null &&
    typeof value === 'object' &&
    (value as { _bsontype?: unknown })._bsontype === 'ObjectId'
  ) {
    return idOf((value as Types.ObjectId).toHexString());
  }
  if (value instanceof Date || value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => mapObjectIds(item, idOf));
  }
  return Object.fromEntries(
    Object.entries(value).map(([k, v]) => [k, mapObjectIds(v, idOf)]),
  );
}
const answerOf = (row: Row, fields: Fields, idOf?: (hex: string) => unknown) =>
  typed(
    mapObjectIds(fields === 'every field' ? row : picked(row, fields), idOf),
  );

type ByIdRead = [
  string,
  (port: AdminOfferSavePort, id: string) => Promise<unknown>,
  Fields,
];
/** The lean reads by id, made outside any run. */
const LEAN_READS: readonly ByIdRead[] = [
  ['programmeForMarkets', (p, id) => p.programmeForMarkets(id), 'every field'],
  ['programmeSource', (p, id) => p.programmeSource(id), SOURCE],
  ['programmeCaps', (p, id) => p.programmeCaps(id), CAPS],
  ['programmeUpsizeCap', (p, id) => p.programmeUpsizeCap(id), UPSIZE_CAP],
  ['programmeToAccept', (p, id) => p.programmeToAccept(id), 'every field'],
  ['programmeHistoryFields', (p, id) => p.programmeHistoryFields(id), HISTORY],
  ['programmeShopNowFields', (p, id) => p.programmeShopNowFields(id), SHOP_NOW],
  ['programmeGoLiveFields', (p, id) => p.programmeGoLiveFields(id), GO_LIVE],
  ['programmeMemberRates', (p, id) => p.programmeMemberRates(id), MEMBER_RATES],
];

type InRunRead = [
  string,
  (
    port: AdminOfferSavePort,
    id: string,
    tx: TransactionToken,
  ) => Promise<unknown>,
  Fields,
];
/** The reads that take part in a run. */
const IN_RUN_READS: readonly InRunRead[] = [
  ['programmeInRun', (p, id, tx) => p.programmeInRun(id, tx), 'every field'],
  [
    'programmeCategories',
    (p, id, tx) => p.programmeCategories(id, tx),
    CATEGORIES,
  ],
  [
    'programmeHistoryFields',
    (p, id, tx) => p.programmeHistoryFields(id, tx),
    HISTORY,
  ],
];

type SchemaRead = [
  string,
  (port: AdminOfferSavePort, id: string) => Promise<unknown>,
  boolean,
];
/** The reads through the schema: the edit read keeps an empty object; the owner read, like a document's JSON, does not. */
const SCHEMA_READS: readonly SchemaRead[] = [
  ['programmeToEdit', (p, id) => p.programmeToEdit(id), false],
  ['committedProgramme', (p, id) => p.committedProgramme(id), true],
];

/** The accept of programme `n` as the check read it from `offer(n)`. */
function acceptOf(n: number, overrides: Partial<PartnerCurrencyAccept> = {}) {
  const accept: PartnerCurrencyAccept = {
    programId: offerKey(n),
    storedCurrency: 'THB',
    storedCaps: { max_cap: 100, upsize_max_cap: 20 },
    held: { currency: 'USD', kept: 'THB', since: HELD_SINCE },
    write: {
      currency: 'USD',
      cap_currency: 'USD',
      max_cap: 5,
      upsize_max_cap: 1,
    },
    ...overrides,
  };
  return accept;
}

/** The broken port's calls, one per method. */
type MethodCall = [string, (port: AdminOfferSavePort) => Promise<unknown>];
const EVERY_METHOD: ReadonlyArray<MethodCall> = [
  ...LEAN_READS.map(([name, read]): MethodCall => [
    name,
    (p) => read(p, offerKey(1)),
  ]),
  ...SCHEMA_READS.map(([name, read]): MethodCall => [
    name,
    (p) => read(p, offerKey(1)),
  ]),
  [
    'editProgramme',
    (p) => p.editProgramme(offerKey(1), { set: { max_cap: 7 } }, null),
  ],
  ['acceptPartnerCurrency', (p) => p.acceptPartnerCurrency(acceptOf(1), null)],
  ['addOfferTermsVersion', (p) => p.addOfferTermsVersion(version(1), null)],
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

/**
 * Runs a call inside a run and notes whether it threw at once. The note is
 * read after the run: an assertion failed inside the run would only reject
 * the run, which a test that asks for a rejection takes as a pass.
 */
function noteThrowAtOnce<T>(
  note: { atOnce: boolean },
  call: () => Promise<T>,
): Promise<T> {
  try {
    return call();
  } catch (error) {
    note.atOnce = true;
    throw error;
  }
}

/** What a promise rejected with; fails the test when it resolves. */
async function rejectionOf(answer: Promise<unknown>): Promise<unknown> {
  let error: unknown;
  let rejected = false;
  try {
    await answer;
  } catch (thrown) {
    rejected = true;
    error = thrown;
  }
  expect(rejected).toBe(true);
  return error;
}

/** A stored row's `updatedAt`, after checking a write stamped it, and the row without it. */
function stamped(row: Row | undefined): Row {
  expect(row).toBeDefined();
  const { updatedAt, ...rest } = row as Row;
  expect(updatedAt).toBeInstanceOf(Date);
  expect((updatedAt as Date).getTime()).toBeGreaterThan(SEEDED.getTime());
  return rest;
}

/** A row without its `updatedAt`. */
function unstamped(row: Row): Row {
  const { updatedAt: _stamp, ...rest } = row;
  void _stamp;
  return rest;
}

const isId = (row: Row, n: number) =>
  (row._id instanceof Types.ObjectId
    ? row._id.toHexString()
    : String(row._id)) === offerKey(n);

/** The 409 the accept answers when the programme no longer holds what the check read. */
function expectNotHeld(error: unknown): void {
  expect(error).toMatchObject({
    status: 409,
    response: { code: 'PARTNER_CURRENCY_NOT_HELD' },
  });
}

/** Thrown inside a run after its writes, to roll the run back. */
class RollBack extends Error {}

export function describeAdminOfferSavePortContract(
  name: string,
  harness: () => AdminOfferSaveContractHarness,
): void {
  describe(`AdminOfferSavePort contract: ${name}`, () => {
    let h: AdminOfferSaveContractHarness;
    let port: AdminOfferSavePort;
    const expectedTyped = (value: unknown) =>
      typed(mapObjectIds(value, h.idOf));
    const ans = (row: Row, fields: Fields) => answerOf(row, fields, h.idOf);
    const run = <T>(fn: (tx: TransactionToken) => Promise<T>) =>
      h.transactions().run(fn);

    beforeAll(() => {
      h = harness();
    });

    beforeEach(async () => {
      await h.reset();
      port = h.port();
    });

    const storedOffer = async (n: number) =>
      (await h.stored('offers')).find((row) => isId(row, n));

    // =======================================================================
    // The lean reads by id, outside any run
    // =======================================================================
    describe.each(LEAN_READS)('%s', (_method, read, fields) => {
      it('answers the programme of the id, the fields it reads as stored, ids as ids and dates as dates, past a twin stored first', async () => {
        const target = offer(21);
        await h.store('offers', twinOf(target, 20), target, offer(22));
        const answer = await read(port, offerKey(21));
        expect(typed(answer)).toStrictEqual(ans(target, fields));
      });

      it('answers each field as stored: no default filled in, no value cast, a field the row lacks absent', async () => {
        const target = offer(31, {
          offer_id: '7031',
          countries: 42,
          countries_iso: ['TH', 7, null],
          commission_store: '3',
          max_cap: '100',
          offer_name_display: 99,
          status: undefined,
          disabled: undefined,
          currency: undefined,
          tracking_period_mode: undefined,
          flow_type: undefined,
          competitor_rates: undefined,
          upsize_special_commission: undefined,
          brand_id: brandKey(31),
        });
        await h.store('offers', target);
        const answer = await read(port, offerKey(31));
        expect(typed(answer)).toStrictEqual(ans(target, fields));
      });

      it('answers no document: a plain object', async () => {
        await h.store('offers', offer(36));
        const answer = (await read(port, offerKey(36))) as object;
        expect(Object.getPrototypeOf(answer)).toBe(Object.prototype);
        expect(typeof (answer as { toObject?: unknown }).toObject).toBe(
          'undefined',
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
        const answer = await read(port, offerKey(51).toUpperCase());
        expect(typed(answer)).toStrictEqual(ans(target, fields));
      });

      it('rejects an id that cannot be a programme id, and does not throw at once', async () => {
        await h.store('offers', offer(61));
        await expect(
          called(() => read(port, 'not-an-id')),
        ).rejects.toBeDefined();
      });
    });

    // =======================================================================
    // The reads that take part in a run
    // =======================================================================
    describe.each(IN_RUN_READS)('%s, in a run', (_method, read, fields) => {
      it('answers the programme as the run sees it: its own edit, which a read without the token does not see', async () => {
        const target = offer(71);
        await h.store('offers', twinOf(target, 70), target, offer(72));
        const changed = {
          categories: 'Synthetic Changed Category',
          max_cap: 555,
          currency: 'USD',
          brand_id: oid(brandKey(99)),
          commission_store: 9,
        };
        let inRun: unknown;
        let outside: unknown;
        await run(async (tx) => {
          await port.editProgramme(offerKey(71), { set: changed }, tx);
          inRun = await read(port, offerKey(71), tx);
          outside = await port.programmeToAccept(offerKey(71));
        });
        // The edit stamps `updatedAt`; every other field is as the run wrote it.
        const inRunRow = inRun as Row;
        if (fields === 'every field') {
          expect((inRunRow.updatedAt as Date).getTime()).toBeGreaterThan(
            SEEDED.getTime(),
          );
        }
        expect(typed(unstamped(inRunRow))).toStrictEqual(
          ans(unstamped({ ...target, ...changed }), fields),
        );
        expect(typed(outside)).toStrictEqual(expectedTyped(target));
      });

      it('answers the stored row past a twin stored first, and null for an id no programme has', async () => {
        const target = offer(81);
        await h.store('offers', twinOf(target, 80), target, offer(83));
        let found: unknown;
        let between: unknown;
        let below: unknown;
        await run(async (tx) => {
          found = await read(port, offerKey(81), tx);
          between = await read(port, offerKey(82), tx);
          below = await read(port, offerKey(79), tx);
        });
        expect(typed(found)).toStrictEqual(ans(target, fields));
        expect(between).toBeNull();
        expect(below).toBeNull();
      });

      it('answers each field as stored, in the id in either case', async () => {
        const target = offer(85, {
          categories: 42,
          max_cap: '100',
          status: undefined,
          tracking_period_mode: undefined,
        });
        await h.store('offers', twinOf(target, 84), target);
        let found: unknown;
        await run(async (tx) => {
          found = await read(port, offerKey(85).toUpperCase(), tx);
        });
        expect(typed(found)).toStrictEqual(ans(target, fields));
      });

      it('rejects an id that cannot be a programme id, and does not throw at once', async () => {
        await h.store('offers', offer(86));
        const note = { atOnce: false };
        await expect(
          run((tx) => noteThrowAtOnce(note, () => read(port, 'not-an-id', tx))),
        ).rejects.toBeDefined();
        expect(note.atOnce).toBe(false);
      });
    });

    // =======================================================================
    // The reads through the schema
    // =======================================================================
    describe.each(SCHEMA_READS)('%s', (_method, read, minimize) => {
      it('answers the programme as the schema reads it back, ids as ids and dates as dates, past a twin stored first', async () => {
        const target = offer(91);
        await h.store('offers', twinOf(target, 90), target, offer(92));
        const answer = await read(port, offerKey(91));
        expect(typed(answer)).toStrictEqual(
          typed(h.asRead(target, { minimize })),
        );
      });

      it("fills the schema's defaults for the paths the row lacks and casts each value to its path's type", async () => {
        const target = offer(93, {
          status: undefined,
          disabled: undefined,
          is_platform: undefined,
          source: undefined,
          tracking_period_mode: undefined,
          flow_type: undefined,
          competitor_rates: undefined,
          upsize_special_commission: undefined,
          commission_store: '3',
          max_cap: '100',
          offer_id: '7093',
        });
        await h.store('offers', target);
        const answer = (await read(port, offerKey(93))) as Row;
        expect(typed(answer)).toStrictEqual(
          typed(h.asRead(target, { minimize })),
        );
        expect(answer.commission_store).toBe(3);
        expect(answer.status).toBe('approved');
        expect(answer.source).toBe('involve');
      });

      it(
        minimize
          ? 'leaves out an empty object, as the document reads into JSON'
          : 'keeps an empty object as one, as the document reads it',
        async () => {
          const target = offer(94, {
            offer_display_tags: {},
            partner_currency_held: {},
          });
          await h.store('offers', target);
          const answer = (await read(port, offerKey(94))) as Row;
          if (minimize) {
            expect('offer_display_tags' in answer).toBe(false);
            expect('partner_currency_held' in answer).toBe(false);
          } else {
            expect(answer.offer_display_tags).toStrictEqual({});
            expect(answer.partner_currency_held).toStrictEqual({});
          }
          expect(typed(answer)).toStrictEqual(
            typed(h.asRead(target, { minimize })),
          );
        },
      );

      it('answers no document: a plain object', async () => {
        await h.store('offers', offer(95));
        const answer = (await read(port, offerKey(95))) as object;
        expect(Object.getPrototypeOf(answer)).toBe(Object.prototype);
        expect(typeof (answer as { toObject?: unknown }).toObject).toBe(
          'undefined',
        );
      });

      it('answers null for an id no programme has, takes the id in either case, and rejects one that cannot be an id', async () => {
        const target = offer(97);
        await h.store('offers', offer(96), target, offer(99));
        await expect(read(port, offerKey(98))).resolves.toBeNull();
        await expect(read(port, offerKey(95))).resolves.toBeNull();
        expect(
          typed(await read(port, offerKey(97).toUpperCase())),
        ).toStrictEqual(typed(h.asRead(target, { minimize })));
        await expect(
          called(() => read(port, 'not-an-id')),
        ).rejects.toBeDefined();
      });
    });

    // =======================================================================
    // editProgramme
    // =======================================================================
    describe('editProgramme', () => {
      const SET = {
        offer_name_display: 'Synthetic Edited Display',
        max_cap: 250,
        commission_store: 4.5,
        disabled: true,
        merchant_domains: ['edited.example.invalid'],
        offer_display_tags: { extra_cashback_tag: true },
        brand_id: oid(brandKey(77)),
      };

      it('sets the fields, stamps updatedAt, changes no other field and no other programme, and answers the row as written as the schema reads it back', async () => {
        const target = offer(101);
        await h.store('offers', twinOf(target, 100), target, offer(102));
        const before = await h.stored('offers');
        const answer = await port.editProgramme(
          offerKey(101),
          { set: SET },
          null,
        );
        const after = await h.stored('offers');
        expect(typed(after.filter((row) => !isId(row, 101)))).toStrictEqual(
          typed(before.filter((row) => !isId(row, 101))),
        );
        const written = after.find((row) => isId(row, 101));
        expect(typed(stamped(written))).toStrictEqual(
          expectedTyped(unstamped({ ...target, ...SET })),
        );
        expect(typed(answer)).toStrictEqual(
          typed(h.asRead(written as Row, { minimize: true })),
        );
        expect(Object.getPrototypeOf(answer)).toBe(Object.prototype);
      });

      it("answers the row as written without an empty object, as the document's JSON leaves it out, while the stored row keeps it", async () => {
        await h.store('offers', offer(116, { offer_display_tags: {} }));
        const answer = (await port.editProgramme(
          offerKey(116),
          { set: { max_cap: 304 } },
          null,
        )) as Row;
        expect('offer_display_tags' in answer).toBe(false);
        expect(answer.max_cap).toBe(304);
        expect((await storedOffer(116))?.offer_display_tags).toStrictEqual({});
      });

      it('removes the policy category when the edit says so, and keeps it otherwise', async () => {
        await h.store('offers', offer(103), offer(104));
        await port.editProgramme(
          offerKey(103),
          {
            set: { categories_normalized: 'edited' },
            unsetPolicyCategory: true,
          },
          null,
        );
        await port.editProgramme(
          offerKey(104),
          { set: { categories_normalized: 'edited' } },
          null,
        );
        const removed = await storedOffer(103);
        const kept = await storedOffer(104);
        expect('policy_category_id' in (removed as Row)).toBe(false);
        expect(removed?.categories_normalized).toBe('edited');
        expect(kept?.policy_category_id).toBe('custom');
        expect(kept?.categories_normalized).toBe('edited');
      });

      it('writes no field whose value is undefined: the stored value stays', async () => {
        await h.store('offers', offer(105));
        await port.editProgramme(
          offerKey(105),
          { set: { logo_desktop: undefined, max_cap: 300 } },
          null,
        );
        const written = await storedOffer(105);
        expect('logo_desktop' in (written as Row)).toBe(false);
        expect(written?.max_cap).toBe(300);
      });

      it('answers null and writes nothing for an id no programme has', async () => {
        await h.store('offers', offer(106), offer(108));
        const before = await h.stored('offers');
        await expect(
          port.editProgramme(offerKey(107), { set: SET }, null),
        ).resolves.toBeNull();
        expect(typed(await h.stored('offers'))).toStrictEqual(typed(before));
      });

      it('takes the id in either case, and rejects one that cannot be an id without throwing at once', async () => {
        await h.store('offers', offer(109));
        await port.editProgramme(
          offerKey(109).toUpperCase(),
          { set: { max_cap: 301 } },
          null,
        );
        expect((await storedOffer(109))?.max_cap).toBe(301);
        await expect(
          called(() =>
            port.editProgramme('not-an-id', { set: { max_cap: 1 } }, null),
          ),
        ).rejects.toBeDefined();
      });

      it('with a token, commits with its run', async () => {
        await h.store('offers', offer(110));
        await run((tx) =>
          port.editProgramme(offerKey(110), { set: { max_cap: 302 } }, tx),
        );
        expect((await storedOffer(110))?.max_cap).toBe(302);
      });

      it('with a token, is gone when its run throws after it', async () => {
        await h.store('offers', offer(111));
        const before = await h.stored('offers');
        await expect(
          run(async (tx) => {
            await port.editProgramme(
              offerKey(111),
              { set: { max_cap: 303 } },
              tx,
            );
            throw new RollBack('after the edit');
          }),
        ).rejects.toBeInstanceOf(RollBack);
        expect(typed(await h.stored('offers'))).toStrictEqual(typed(before));
      });

      it('in a run, a duplicate key rejects with DuplicateKeyError, spoils the token and commits nothing', async () => {
        await h.store('offers', offer(112), offer(113));
        const before = await h.stored('offers');
        const thrown: unknown[] = [];
        await expect(
          run(async (tx) => {
            thrown.push(
              await rejectionOf(
                port.editProgramme(
                  offerKey(113),
                  { set: { offer_id: 7112 } },
                  tx,
                ),
              ),
            );
            thrown.push(
              await rejectionOf(port.programmeInRun(offerKey(113), tx)),
            );
            throw thrown[0];
          }),
        ).rejects.toBeInstanceOf(DuplicateKeyError);
        expect(thrown[0]).toBeInstanceOf(DuplicateKeyError);
        expect(thrown[1]).toBe(thrown[0]);
        expect(typed(await h.stored('offers'))).toStrictEqual(typed(before));
      });

      it('outside a run, a duplicate key rejects and writes nothing', async () => {
        await h.store('offers', offer(114), offer(115));
        const before = await h.stored('offers');
        await expect(
          port.editProgramme(offerKey(115), { set: { offer_id: 7114 } }, null),
        ).rejects.toBeDefined();
        expect(typed(await h.stored('offers'))).toStrictEqual(typed(before));
      });
    });

    // =======================================================================
    // acceptPartnerCurrency
    // =======================================================================
    describe('acceptPartnerCurrency', () => {
      /** Stores a twin, the target and a row above; accepts; answers the rows before and after. */
      async function accept(
        target: Row,
        input: PartnerCurrencyAccept,
        tx: TransactionToken | null = null,
      ) {
        await h.store('offers', twinOf(target, 120), target, offer(122));
        const before = await h.stored('offers');
        const answer = port.acceptPartnerCurrency(input, tx);
        return { before, answer };
      }

      it('writes the currency, the caps currency and the caps, removes the held record, stamps updatedAt, changes nothing else, and answers the row as stored', async () => {
        const target = offer(121);
        const { before, answer } = await accept(target, acceptOf(121));
        const row = await answer;
        const after = await h.stored('offers');
        expect(typed(after.filter((r) => !isId(r, 121)))).toStrictEqual(
          typed(before.filter((r) => !isId(r, 121))),
        );
        const written = after.find((r) => isId(r, 121)) as Row;
        const { partner_currency_held: _held, ...kept } = target;
        void _held;
        expect(typed(stamped(written))).toStrictEqual(
          expectedTyped(
            unstamped({
              ...kept,
              currency: 'USD',
              cap_currency: 'USD',
              max_cap: 5,
              upsize_max_cap: 1,
            }),
          ),
        );
        expect(typed(row)).toStrictEqual(typed(written));
        expect(Object.getPrototypeOf(row)).toBe(Object.prototype);
      });

      it.each([
        ['the currency', { currency: 'SGD' }],
        ['the Max cap', { max_cap: 101 }],
        ['the upsize Max cap', { upsize_max_cap: 21 }],
        [
          "the held record's currency",
          {
            partner_currency_held: {
              currency: 'EUR',
              kept: 'THB',
              since: HELD_SINCE,
            },
          },
        ],
        [
          "the held record's kept currency",
          {
            partner_currency_held: {
              currency: 'USD',
              kept: 'SGD',
              since: HELD_SINCE,
            },
          },
        ],
        ['no held record', { partner_currency_held: undefined }],
      ])(
        'refuses with the 409 and writes nothing when the programme no longer stores %s the check read',
        async (_clause, stored) => {
          const target = offer(121, stored);
          const { before, answer } = await accept(target, acceptOf(121));
          expectNotHeld(await rejectionOf(answer));
          expect(typed(await h.stored('offers'))).toStrictEqual(typed(before));
        },
      );

      it('refuses with the 409 and writes nothing, the twin included, for an id no programme has', async () => {
        const { before, answer } = await accept(offer(121), acceptOf(119));
        expectNotHeld(await rejectionOf(answer));
        expect(typed(await h.stored('offers'))).toStrictEqual(typed(before));
      });

      it.each([
        ['no currency field', { currency: undefined }],
        ['a null currency', { currency: null }],
      ])('matches %s when the check read none', async (_case, stored) => {
        const target = offer(121, stored);
        const { answer } = await accept(
          target,
          acceptOf(121, { storedCurrency: undefined }),
        );
        await expect(answer).resolves.toMatchObject({ currency: 'USD' });
      });

      it.each([
        ['an empty currency', { currency: '' }],
        ['the currency THB', { currency: 'THB' }],
      ])('refuses %s when the check read none', async (_case, stored) => {
        const { before, answer } = await accept(
          offer(121, stored),
          acceptOf(121, { storedCurrency: undefined }),
        );
        expectNotHeld(await rejectionOf(answer));
        expect(typed(await h.stored('offers'))).toStrictEqual(typed(before));
      });

      it.each([
        [
          'max_cap',
          { max_cap: undefined },
          { max_cap: undefined, upsize_max_cap: 20 },
        ],
        [
          'max_cap',
          { max_cap: null },
          { max_cap: undefined, upsize_max_cap: 20 },
        ],
        [
          'upsize_max_cap',
          { upsize_max_cap: undefined },
          { max_cap: 100, upsize_max_cap: undefined },
        ],
        [
          'upsize_max_cap',
          { upsize_max_cap: null },
          { max_cap: 100, upsize_max_cap: undefined },
        ],
      ])(
        'matches a missing or null %s when the check read none',
        async (_field, stored, storedCaps) => {
          const { answer } = await accept(
            offer(121, stored),
            acceptOf(121, { storedCaps }),
          );
          await expect(answer).resolves.toMatchObject({ currency: 'USD' });
        },
      );

      it.each([
        ['max_cap', { max_cap: 0 }, { max_cap: undefined, upsize_max_cap: 20 }],
        [
          'upsize_max_cap',
          { upsize_max_cap: 0 },
          { max_cap: 100, upsize_max_cap: undefined },
        ],
      ])(
        'refuses a stored %s of 0 when the check read none',
        async (_field, stored, storedCaps) => {
          const { before, answer } = await accept(
            offer(121, stored),
            acceptOf(121, { storedCaps }),
          );
          expectNotHeld(await rejectionOf(answer));
          expect(typed(await h.stored('offers'))).toStrictEqual(typed(before));
        },
      );

      it('writes only the caps it is given: a cap left out stays as stored, a null cap is written null', async () => {
        const { answer } = await accept(
          offer(121),
          acceptOf(121, {
            write: {
              currency: 'USD',
              cap_currency: 'USD',
              upsize_max_cap: null,
            },
          }),
        );
        await answer;
        const written = await storedOffer(121);
        expect(written?.max_cap).toBe(100);
        expect(written?.upsize_max_cap).toBeNull();
        expect(written?.currency).toBe('USD');
        expect(written?.cap_currency).toBe('USD');
      });

      it('with a token, commits with its run', async () => {
        await h.store('offers', offer(123));
        await run((tx) => port.acceptPartnerCurrency(acceptOf(123), tx));
        expect((await storedOffer(123))?.currency).toBe('USD');
      });

      it('with a token, is gone when its run throws after it', async () => {
        await h.store('offers', offer(124));
        const before = await h.stored('offers');
        await expect(
          run(async (tx) => {
            await port.acceptPartnerCurrency(acceptOf(124), tx);
            throw new RollBack('after the accept');
          }),
        ).rejects.toBeInstanceOf(RollBack);
        expect(typed(await h.stored('offers'))).toStrictEqual(typed(before));
      });

      it('rejects a programme id that cannot be one, and does not throw at once', async () => {
        await h.store('offers', offer(125));
        await expect(
          called(() =>
            port.acceptPartnerCurrency(
              { ...acceptOf(125), programId: 'not-an-id' },
              null,
            ),
          ),
        ).rejects.toBeDefined();
      });
    });

    // =======================================================================
    // addOfferTermsVersion
    // =======================================================================
    describe('addOfferTermsVersion', () => {
      /** The stored version without its new id, after checking the id is an id. */
      function withoutNewId(row: Row | undefined): Row {
        expect(row).toBeDefined();
        const { _id, ...rest } = row as Row;
        if (h.isStoreId) {
          expect(h.isStoreId(_id)).toBe(true);
        } else {
          expect((_id as { _bsontype?: unknown })._bsontype).toBe('ObjectId');
        }
        return rest;
      }

      it('appends the version as given, the programme ref an id and the dates dates, stamped with recorded_at', async () => {
        await port.addOfferTermsVersion(version(131), null);
        const rows = await h.stored('terms');
        expect(rows).toHaveLength(1);
        const { recorded_at, ...rest } = withoutNewId(rows[0]);
        expect(recorded_at).toBeInstanceOf(Date);
        expect(typed(rest)).toStrictEqual(
          expectedTyped({ ...version(131), __v: 0 }),
        );
      });

      it('appends beside the stored versions, changing none', async () => {
        const kept = { _id: oid(versionKey(1)), ...version(130) };
        await h.store('terms', kept);
        await port.addOfferTermsVersion(version(132), null);
        const rows = await h.stored('terms');
        expect(rows).toHaveLength(2);
        expect(typed(rows[0])).toStrictEqual(expectedTyped(kept));
      });

      it('with a token, commits with its run', async () => {
        await run((tx) => port.addOfferTermsVersion(version(133), tx));
        expect(await h.stored('terms')).toHaveLength(1);
      });

      it('with a token, is gone when its run throws after it', async () => {
        await expect(
          run(async (tx) => {
            await port.addOfferTermsVersion(version(134), tx);
            throw new RollBack('after the version');
          }),
        ).rejects.toBeInstanceOf(RollBack);
        expect(await h.stored('terms')).toHaveLength(0);
      });

      it('in a run, a version whose id is taken rejects with DuplicateKeyError, spoils the token and commits nothing', async () => {
        const kept = { _id: oid(versionKey(2)), ...version(135) };
        await h.store('terms', kept);
        await h.store('offers', offer(135));
        const thrown: unknown[] = [];
        await expect(
          run(async (tx) => {
            await port.editProgramme(
              offerKey(135),
              { set: { max_cap: 999 } },
              tx,
            );
            thrown.push(
              await rejectionOf(
                port.addOfferTermsVersion(
                  { ...version(136), _id: oid(versionKey(2)) },
                  tx,
                ),
              ),
            );
            thrown.push(
              await rejectionOf(port.programmeInRun(offerKey(135), tx)),
            );
            throw thrown[0];
          }),
        ).rejects.toBeInstanceOf(DuplicateKeyError);
        expect(thrown[0]).toBeInstanceOf(DuplicateKeyError);
        expect(thrown[1]).toBe(thrown[0]);
        expect(typed(await h.stored('terms'))).toStrictEqual(
          expectedTyped([kept]),
        );
        expect((await storedOffer(135))?.max_cap).toBe(100);
      });

      it('outside a run, a version whose id is taken rejects and writes nothing', async () => {
        const kept = { _id: oid(versionKey(3)), ...version(137) };
        await h.store('terms', kept);
        await expect(
          port.addOfferTermsVersion(
            { ...version(138), _id: oid(versionKey(3)) },
            null,
          ),
        ).rejects.toBeDefined();
        expect(typed(await h.stored('terms'))).toStrictEqual(
          expectedTyped([kept]),
        );
      });

      it('writes nothing, and resolves, when the adapter has no terms history store', async () => {
        await expect(
          h.portWithoutTerms().addOfferTermsVersion(version(139), null),
        ).resolves.toBeUndefined();
        await run((tx) =>
          h.portWithoutTerms().addOfferTermsVersion(version(139), tx),
        );
        expect(await h.stored('terms')).toHaveLength(0);
      });
    });

    // =======================================================================
    // A store that is down
    // =======================================================================
    describe('a store that is down', () => {
      it.each(EVERY_METHOD)(
        '%s rejects, and does not throw at once',
        async (_method, call) => {
          const broken = h.brokenPort();
          await expect(called(() => call(broken))).rejects.toBeDefined();
        },
      );

      it.each(IN_RUN_READS)(
        '%s rejects in a run, and does not throw at once',
        async (_method, read) => {
          const broken = h.brokenPort();
          const note = { atOnce: false };
          await expect(
            run((tx) =>
              noteThrowAtOnce(note, () => read(broken, offerKey(1), tx)),
            ),
          ).rejects.toBeDefined();
          expect(note.atOnce).toBe(false);
        },
      );

      it.each<
        [
          string,
          (p: AdminOfferSavePort, tx: TransactionToken) => Promise<unknown>,
        ]
      >([
        [
          'editProgramme',
          (p: AdminOfferSavePort, tx: TransactionToken) =>
            p.editProgramme(offerKey(1), { set: { max_cap: 7 } }, tx),
        ],
        [
          'acceptPartnerCurrency',
          (p: AdminOfferSavePort, tx: TransactionToken) =>
            p.acceptPartnerCurrency(acceptOf(1), tx),
        ],
        [
          'addOfferTermsVersion',
          (p: AdminOfferSavePort, tx: TransactionToken) =>
            p.addOfferTermsVersion(version(1), tx),
        ],
      ])(
        '%s rejects in a run, and does not throw at once',
        async (_method, write) => {
          const broken = h.brokenPort();
          const note = { atOnce: false };
          await expect(
            run((tx) => noteThrowAtOnce(note, () => write(broken, tx))),
          ).rejects.toBeDefined();
          expect(note.atOnce).toBe(false);
        },
      );
    });
  });
}
