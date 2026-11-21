import { Types } from 'mongoose';

import { expectExactPortRow } from 'src/test-support/mongo-port-contract';

import type { SearchRulesPort } from './search-rules.port';

/**
 * The contract every `SearchRulesPort` adapter keeps (#6402 Part 25b). In CI
 * the real MongoDB adapter runs it over in-memory models
 * (`search-rules.port.contract.fake.spec.ts`); a real replica set runs it
 * with `npm run test:mongo` (`search-rules.port.contract.mongo.spec.ts`),
 * which also pins the collection names. Data is synthetic.
 *
 * - Every read by id and every write has a decoy row stored BEFORE the row it
 *   targets, so a call that loses its id reaches the decoy. Each target is a
 *   row a plausible added predicate would drop (an inactive or blocked rule,
 *   a rejected shop), so an adapter that narrows a read or a write by id
 *   fails too.
 * - The id no row has sorts below every stored rule and shop, and each
 *   unknown-id test stores a row above it, so a read or a write whose id
 *   clause is widened upward (`_id: { $gte: id }`) reaches that row and
 *   fails. The decoy stored before each target catches an id clause that is
 *   dropped or widened downward (`$lte`).
 * - The two filtered reads have a decoy for each clause: an inactive rule
 *   beside rules that are active, missing or null; for the boost list, a row
 *   that matches only through each branch of its `$or` (a `'boost'` rule, and
 *   a legacy rule with no treatment) and rows that match neither (pinned,
 *   blocked, a null treatment, `'Boost'`).
 * - Each sorted list pins its sort with rows stored against it, ids and other
 *   keys that run against it, and missing and null values.
 * - The shop reads list wanted and unwanted shops in one store, answer
 *   exactly the named fields, and find an upper-case id.
 * - Every method rejects on a store that is down.
 */
export interface SearchRulesContractHarness {
  /** A port over the stores the suite empties before each test. */
  port(): SearchRulesPort;
  /** Empties both stores. */
  reset(): Promise<void>;
  /** Writes rows exactly as given, outside the port. */
  store(kind: RulesStore, ...rows: Row[]): Promise<void>;
  /** Every row of a store as stored, read outside the port, its id as text, by id. */
  stored(kind: RulesStore): Promise<Row[]>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SearchRulesPort;
}

export type RulesStore = 'rules' | 'offers';

type Row = Record<string, unknown>;
type Window = { from: number; to: number };

const at = (iso: string) => new Date(`2026-11-${iso}Z`);
const hexOf = (prefix: string, n: number) =>
  `${prefix}${String(n).padStart(24 - prefix.length, '0')}`;
/** A rule's id, as the port takes and answers it. */
const ruleId = (n: number) => hexOf('6425e1', n);
/** A shop's id, as the port takes and answers it. */
const offerId = (n: number) => hexOf('6425e2', n);
/**
 * An id no stored row has. It sorts below every stored rule (`6425e1...`)
 * and shop (`6425e2...`), so an adapter that widens an id clause upward
 * (`_id: { $gte: id }`) finds a stored row for it (#6858 review L1).
 */
const NO_SUCH_ID = hexOf('6425e0', 1);

/** A stored rule with every field the schema has. */
function rule(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(ruleId(n)),
    offer_id: offerId(n),
    treatment: 'boost',
    keywords: [`synthetic word ${n}`],
    weight: n,
    boost_weight: n,
    reason: `synthetic reason ${n}`,
    is_active: true,
    createdAt: at(`01T0${n % 10}:00:00.000`),
    updatedAt: at(`02T0${n % 10}:00:00.000`),
    __v: 0,
    ...overrides,
  };
}

/** A stored shop with the fields the reads name and some they never name. */
function offer(n: number, overrides: Row = {}): Row {
  return {
    _id: new Types.ObjectId(offerId(n)),
    offer_id: `synthetic-programme-${n}`,
    offer_name: `Synthetic Shop ${n} - CPS`,
    countries: 'Thailand',
    status: 'approved',
    countries_iso: ['TH'],
    offer_name_display: `Synthetic Shop ${n}`,
    source: 'synthetic',
    createdAt: at(`05T0${n % 10}:00:00.000`),
    __v: 0,
    ...overrides,
  };
}

/** The row without these keys: a legacy row that never stored them. */
function without(row: Row, ...keys: string[]): Row {
  const copy = { ...row };
  for (const key of keys) delete copy[key];
  return copy;
}

/** What the port answers for a stored row: every field as stored, the id as text. */
const answered = (row: Row): Row => ({
  ...row,
  _id: (row._id as Types.ObjectId).toHexString(),
});

/** What a read of named fields answers: the id and those fields the row has. */
const picked = (row: Row, keys: readonly string[]): Row =>
  Object.fromEntries(
    Object.entries(answered(row)).filter(([key]) => keys.includes(key)),
  );

const byId = (rows: Row[]) =>
  [...rows].sort((a, b) => String(a._id).localeCompare(String(b._id)));

/** Runs a write and answers the clock's bounds around it. */
async function timed<T>(
  run: () => Promise<T>,
): Promise<{ value: T; window: Window }> {
  const from = Date.now();
  const value = await run();
  return { value, window: { from, to: Date.now() } };
}

function expectWrittenWithin(value: unknown, window: Window): void {
  expect(value).toBeInstanceOf(Date);
  const ms = (value as Date).getTime();
  expect(ms).toBeGreaterThanOrEqual(window.from);
  expect(ms).toBeLessThanOrEqual(window.to);
}

const NAMES_AND_MARKETS = [
  '_id',
  'offer_name',
  'offer_name_display',
  'countries_iso',
  'countries',
] as const;
const NAMES = ['_id', 'offer_name', 'offer_name_display'] as const;
const MARKETS = ['_id', 'countries_iso', 'countries'] as const;

export function describeSearchRulesPortContract(
  name: string,
  makeHarness: () => SearchRulesContractHarness,
): void {
  describe(`SearchRulesPort contract: ${name}`, () => {
    let harness: SearchRulesContractHarness;
    let port: SearchRulesPort;

    beforeAll(() => {
      harness = makeHarness();
    });

    beforeEach(async () => {
      await harness.reset();
      port = harness.port();
    });

    describe('listRules', () => {
      it('answers every rule with every stored field, its id as text, the latest update first, then the latest creation, with none last', async () => {
        // In the promised order; the ids and the boost weights run against it.
        const wanted = [
          rule(4, {
            updatedAt: at('10T00:00:00.000'),
            createdAt: at('03T00:00:00.000'),
          }),
          rule(2, {
            updatedAt: at('10T00:00:00.000'),
            createdAt: at('02T00:00:00.000'),
            is_active: false,
          }),
          // The latest creation of all: a sort on creation first puts it first.
          rule(6, {
            updatedAt: at('09T00:00:00.000'),
            createdAt: at('09T12:00:00.000'),
            treatment: 'blocked',
            weight: 99,
            boost_weight: 99,
          }),
          rule(1, {
            updatedAt: at('08T00:00:00.000'),
            createdAt: null,
            treatment: 'pinned',
          }),
          without(
            rule(7, {
              createdAt: at('07T00:00:00.000'),
              note: 'a field the schema never had',
            }),
            'updatedAt',
          ),
          rule(3, {
            updatedAt: null,
            createdAt: at('05T00:00:00.000'),
            treatment: null,
          }),
          // A legacy rule that stored only its shop and its boost weight.
          without(
            rule(5),
            'treatment',
            'keywords',
            'weight',
            'reason',
            'is_active',
            'createdAt',
            'updatedAt',
            '__v',
          ),
        ];
        await harness.store('rules', ...[...wanted].reverse());

        const listed = await port.listRules();

        for (const row of listed) {
          expectExactPortRow(row, Object.keys(row));
        }
        expect(listed).toEqual(wanted.map(answered));
        expectExactPortRow(listed[6], ['_id', 'offer_id', 'boost_weight']);
        expectExactPortRow(listed[4], Object.keys(wanted[4]));
      });

      it('answers no rules when none is stored', async () => {
        await harness.store('offers', offer(1));
        await expect(port.listRules()).resolves.toEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expect(harness.brokenPort().listRules()).rejects.toThrow();
      });
    });

    describe('activeRules', () => {
      it('answers every rule whose is_active is true, missing or null, with every stored field, and no rule whose is_active is false', async () => {
        const rows = [
          // Stored first: the same as rule 2 but its id and is_active.
          rule(1, { treatment: 'pinned', is_active: false }),
          rule(2, { treatment: 'pinned' }),
          without(rule(3, { treatment: null }), 'is_active'),
          rule(4, { is_active: null, treatment: 'blocked' }),
          rule(5, { is_active: false, treatment: 'blocked' }),
          without(rule(6), 'treatment'),
        ];
        await harness.store('rules', ...rows);

        const listed = await port.activeRules();

        for (const row of listed) {
          expectExactPortRow(row, Object.keys(row));
        }
        expect(byId(listed)).toEqual(
          [rows[1], rows[2], rows[3], rows[5]].map(answered),
        );
      });

      it('answers no rules when every rule is inactive', async () => {
        await harness.store(
          'rules',
          rule(1, { is_active: false }),
          rule(2, { is_active: false, treatment: 'blocked' }),
        );
        await expect(port.activeRules()).resolves.toEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expect(harness.brokenPort().activeRules()).rejects.toThrow();
      });
    });

    describe('listBoostRules', () => {
      it("answers the 'boost' rules and the rules with no treatment, with every stored field, the highest boost weight first with none last, and no other rule", async () => {
        // In the promised order; the ids and the weights run against it.
        const wanted = [
          // Only through `treatment: 'boost'`.
          rule(3, { boost_weight: 9, weight: 1 }),
          // Only through "no treatment field".
          without(rule(5, { boost_weight: 5, weight: 9 }), 'treatment'),
          rule(1, { boost_weight: 0, weight: 5, is_active: false }),
          rule(6, { boost_weight: -2, weight: 0 }),
        ];
        // Last, tied: no boost weight, missing or null.
        const unweighted = [
          without(rule(2), 'treatment', 'boost_weight'),
          rule(4, { boost_weight: null }),
        ];
        // Neither branch, each with a weight that would put it first.
        const others = [
          rule(7, { treatment: 'pinned', boost_weight: 99 }),
          rule(8, { treatment: 'blocked', boost_weight: 98 }),
          rule(9, { treatment: null, boost_weight: 97 }),
          rule(10, { treatment: 'Boost', boost_weight: 96 }),
        ];
        await harness.store(
          'rules',
          ...others,
          ...unweighted,
          ...[...wanted].reverse(),
        );

        const listed = await port.listBoostRules();

        for (const row of listed) {
          expectExactPortRow(row, Object.keys(row));
        }
        expect(listed.slice(0, 4)).toEqual(wanted.map(answered));
        expect(byId(listed.slice(4))).toEqual(unweighted.map(answered));
        expect(listed).toHaveLength(6);
      });

      it('answers no rules when no rule is a boost rule', async () => {
        await harness.store(
          'rules',
          rule(1, { treatment: 'pinned' }),
          rule(2, { treatment: null }),
        );
        await expect(port.listBoostRules()).resolves.toEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expect(harness.brokenPort().listBoostRules()).rejects.toThrow();
      });
    });

    describe('rule', () => {
      it('answers the rule with this id with every stored field, an inactive blocked rule too, and not the rule stored before it', async () => {
        const target = without(
          rule(2, { is_active: false, treatment: 'blocked', note: null }),
          'weight',
          'reason',
        );
        await harness.store('rules', rule(1), target);

        const found = await port.rule(ruleId(2));

        expect(found).toEqual(answered(target));
        expectExactPortRow(found, Object.keys(target));
      });

      it('answers null for an id no rule has', async () => {
        // Rule 1 sorts above this id, so a read widened to `$gte` finds it.
        await harness.store('rules', rule(1));
        await harness.store(
          'offers',
          offer(1, { _id: new Types.ObjectId(NO_SUCH_ID) }),
        );

        await expect(port.rule(NO_SUCH_ID)).resolves.toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expect(harness.brokenPort().rule(ruleId(1))).rejects.toThrow();
      });
    });

    describe('ruleOfferId', () => {
      it('answers the id and the shop id of the rule with this id, an inactive pinned rule too, no other field, and not the rule stored before it', async () => {
        await harness.store(
          'rules',
          rule(1),
          rule(2, { is_active: false, treatment: 'pinned' }),
        );

        const found = await port.ruleOfferId(ruleId(2));

        expect(found).toStrictEqual({ _id: ruleId(2), offer_id: offerId(2) });
        expectExactPortRow(found, ['_id', 'offer_id']);
      });

      it('answers the id alone for a rule with no shop id, and a null shop id as stored', async () => {
        await harness.store(
          'rules',
          without(rule(3), 'offer_id'),
          rule(4, { offer_id: null }),
        );

        await expect(port.ruleOfferId(ruleId(3))).resolves.toStrictEqual({
          _id: ruleId(3),
        });
        await expect(port.ruleOfferId(ruleId(4))).resolves.toStrictEqual({
          _id: ruleId(4),
          offer_id: null,
        });
      });

      it('answers null for an id no rule has', async () => {
        // Rule 1 sorts above this id, so a read widened to `$gte` finds it.
        await harness.store('rules', rule(1));
        await harness.store(
          'offers',
          offer(1, { _id: new Types.ObjectId(NO_SUCH_ID) }),
        );

        await expect(port.ruleOfferId(NO_SUCH_ID)).resolves.toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().ruleOfferId(ruleId(1)),
        ).rejects.toThrow();
      });
    });

    describe('addRule', () => {
      it('adds a rule with the defaults, stamped now, and answers it as stored', async () => {
        await harness.store('rules', rule(1));

        const { value: added, window } = await timed(() =>
          port.addRule({ offer_id: offerId(1) }),
        );

        expectExactPortRow(added, [
          '_id',
          'offer_id',
          'treatment',
          'keywords',
          'boost_weight',
          'is_active',
          'createdAt',
          'updatedAt',
          '__v',
        ]);
        expect(added).toEqual({
          _id: expect.stringMatching(/^[0-9a-f]{24}$/),
          offer_id: offerId(1),
          treatment: 'boost',
          keywords: [],
          boost_weight: 1,
          is_active: true,
          createdAt: added.updatedAt,
          updatedAt: expect.any(Date),
          __v: 0,
        });
        expectWrittenWithin(added.updatedAt, window);
        expect(await harness.stored('rules')).toEqual(
          byId([answered(rule(1)), added]),
        );
      });

      it('stores every given field as given', async () => {
        const added = await port.addRule({
          offer_id: offerId(2),
          treatment: 'pinned',
          keywords: ['synthetic a', 'synthetic b'],
          weight: 0,
          boost_weight: -3,
          reason: 'synthetic why',
          is_active: false,
        });

        expect(added).toEqual(
          expect.objectContaining({
            offer_id: offerId(2),
            treatment: 'pinned',
            keywords: ['synthetic a', 'synthetic b'],
            weight: 0,
            boost_weight: -3,
            reason: 'synthetic why',
            is_active: false,
          }),
        );
        expect(await harness.stored('rules')).toEqual([added]);
      });

      it('stores a shop id that is not an id as given', async () => {
        const added = await port.addRule({ offer_id: 'not-an-object-id' });

        expect(added.offer_id).toBe('not-an-object-id');
        expect(await harness.stored('rules')).toEqual([added]);
      });

      it('refuses a missing or empty shop id, an unknown treatment and a negative weight, and stores nothing', async () => {
        await harness.store('rules', rule(1));

        await expect(port.addRule({ treatment: 'boost' })).rejects.toThrow();
        await expect(port.addRule({ offer_id: '' })).rejects.toThrow();
        await expect(
          port.addRule({ offer_id: offerId(3), treatment: 'other' as never }),
        ).rejects.toThrow();
        await expect(
          port.addRule({ offer_id: offerId(3), weight: -1 }),
        ).rejects.toThrow();
        expect(await harness.stored('rules')).toEqual([answered(rule(1))]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().addRule({ offer_id: offerId(1) }),
        ).rejects.toThrow();
      });
    });

    describe('updateRule', () => {
      it('sets exactly the given fields and the update time on the rule with this id, an inactive one too, and answers it after the write', async () => {
        const target = rule(2, { is_active: false, treatment: 'blocked' });
        await harness.store('rules', rule(1), target);

        const { value: updated, window } = await timed(() =>
          port.updateRule(ruleId(2), {
            keywords: ['synthetic new'],
            weight: 4,
            boost_weight: 4,
            is_active: true,
          }),
        );

        expect(updated).toEqual({
          ...answered(target),
          keywords: ['synthetic new'],
          weight: 4,
          boost_weight: 4,
          is_active: true,
          updatedAt: expect.any(Date),
        });
        expectExactPortRow(updated, Object.keys(target));
        expectWrittenWithin(updated!.updatedAt, window);
        expect(await harness.stored('rules')).toEqual([
          answered(rule(1)),
          updated,
        ]);
      });

      it('moves only the update time when no field is given, or a stored value is given again', async () => {
        await harness.store(
          'rules',
          rule(1),
          rule(2, { is_active: false }),
          rule(3),
        );

        const { value: none, window } = await timed(() =>
          port.updateRule(ruleId(2), {}),
        );
        const same = await port.updateRule(ruleId(3), {
          treatment: 'boost',
          weight: 3,
          boost_weight: 3,
        });

        expect(none).toEqual({
          ...answered(rule(2, { is_active: false })),
          updatedAt: expect.any(Date),
        });
        expectWrittenWithin(none!.updatedAt, window);
        expect(same).toEqual({
          ...answered(rule(3)),
          updatedAt: expect.any(Date),
        });
        expect((same!.updatedAt as Date).getTime()).not.toBe(
          (rule(3).updatedAt as Date).getTime(),
        );
        expect(await harness.stored('rules')).toEqual([
          answered(rule(1)),
          none,
          same,
        ]);
      });

      it('stores a value as given, with no check of the rule rules', async () => {
        await harness.store('rules', rule(1), rule(2));

        const updated = await port.updateRule(ruleId(2), {
          offer_id: '',
          treatment: 'other' as never,
          weight: -1,
        });

        expect(updated).toEqual(
          expect.objectContaining({
            offer_id: '',
            treatment: 'other',
            weight: -1,
          }),
        );
        expect((await harness.stored('rules'))[1]).toEqual(updated);
      });

      it('answers a legacy rule with the schema defaults it lacks, and stores none of them', async () => {
        const legacy = without(
          rule(2, { reason: null }),
          'treatment',
          'keywords',
          'boost_weight',
          'is_active',
        );
        await harness.store('rules', rule(1), legacy);

        const updated = await port.updateRule(ruleId(2), { weight: 6 });

        expect(updated).toEqual({
          treatment: 'boost',
          keywords: [],
          boost_weight: 1,
          is_active: true,
          ...answered(legacy),
          weight: 6,
          updatedAt: expect.any(Date),
        });
        expectExactPortRow(updated, [
          ...Object.keys(legacy),
          'treatment',
          'keywords',
          'boost_weight',
          'is_active',
        ]);
        expect((await harness.stored('rules'))[1]).toEqual({
          ...answered(legacy),
          weight: 6,
          updatedAt: updated!.updatedAt,
        });
      });

      it('answers a treatment stored as null as null, with no default', async () => {
        await harness.store('rules', rule(1), rule(2, { treatment: null }));

        const updated = await port.updateRule(ruleId(2), { weight: 2 });

        expect(updated!.treatment).toBeNull();
      });

      it('answers null for an id no rule has, and writes and creates nothing', async () => {
        // Rule 1 sorts above this id, so a write widened to `$gte` changes it.
        await harness.store('rules', rule(1));

        await expect(
          port.updateRule(NO_SUCH_ID, { weight: 9 }),
        ).resolves.toBeNull();
        expect(await harness.stored('rules')).toEqual([answered(rule(1))]);
      });

      it('leaves the fields object it was given as it was', async () => {
        await harness.store('rules', rule(1));
        const fields = { keywords: ['synthetic renamed'], weight: 2 };

        await port.updateRule(ruleId(1), fields);

        expect(fields).toStrictEqual({
          keywords: ['synthetic renamed'],
          weight: 2,
        });
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().updateRule(ruleId(1), { weight: 1 }),
        ).rejects.toThrow();
      });
    });

    describe('deleteRule', () => {
      it('deletes the rule with this id, an inactive one too, and not the rule stored before it', async () => {
        await harness.store(
          'rules',
          rule(1),
          rule(2, { is_active: false, treatment: 'blocked' }),
          rule(3),
        );

        await port.deleteRule(ruleId(2));

        expect(await harness.stored('rules')).toEqual(
          [rule(1), rule(3)].map(answered),
        );
      });

      it('changes nothing for an id no rule has, and does not fail', async () => {
        // Rule 1 sorts above this id, so a delete widened to `$gte` removes it.
        await harness.store('rules', rule(1));

        await expect(port.deleteRule(NO_SUCH_ID)).resolves.toBeUndefined();
        expect(await harness.stored('rules')).toEqual([answered(rule(1))]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().deleteRule(ruleId(1)),
        ).rejects.toThrow();
      });
    });

    describe('offerMarkets', () => {
      it('answers the id and the markets of the shop with this id, a rejected one too, no other field, and not the shop stored before it', async () => {
        const target = offer(2, {
          status: 'rejected',
          is_active: false,
          countries: 'Vietnam',
          countries_iso: ['VN', 'TH'],
        });
        await harness.store('offers', offer(1), target);

        const found = await port.offerMarkets(offerId(2));

        expect(found).toStrictEqual(picked(target, MARKETS));
        expectExactPortRow(found, MARKETS);
      });

      it('finds the shop by its id in upper case', async () => {
        await harness.store('offers', offer(1), offer(2));

        await expect(
          port.offerMarkets(offerId(2).toUpperCase()),
        ).resolves.toStrictEqual(picked(offer(2), MARKETS));
      });

      it('answers the id alone for a shop with no markets, and null markets as stored', async () => {
        await harness.store(
          'offers',
          without(offer(3), 'countries', 'countries_iso'),
          offer(4, { countries: null, countries_iso: null }),
        );

        await expect(port.offerMarkets(offerId(3))).resolves.toStrictEqual({
          _id: offerId(3),
        });
        await expect(port.offerMarkets(offerId(4))).resolves.toStrictEqual({
          _id: offerId(4),
          countries: null,
          countries_iso: null,
        });
      });

      it('answers null for an id no shop has', async () => {
        // Shop 1 sorts above this id, so a read widened to `$gte` finds it.
        await harness.store('offers', offer(1));
        await harness.store(
          'rules',
          rule(1, { _id: new Types.ObjectId(NO_SUCH_ID) }),
        );

        await expect(port.offerMarkets(NO_SUCH_ID)).resolves.toBeNull();
      });

      it('rejects when the store is down', async () => {
        await expect(
          harness.brokenPort().offerMarkets(offerId(1)),
        ).rejects.toThrow();
      });
    });

    describe.each([
      ['offersWithNamesAndMarkets', NAMES_AND_MARKETS],
      ['offerNames', NAMES],
      ['offerMarketsOf', MARKETS],
    ] as const)('%s', (method, keys) => {
      const read = (on: SearchRulesPort, ids: readonly string[]) =>
        on[method](ids) as Promise<Row[]>;

      it(`answers ${keys.join(', ')} of each listed shop, a rejected or pending one too, and no other shop`, async () => {
        const wanted = [
          offer(2, { status: 'rejected' }),
          offer(4, {
            status: 'pending_review',
            is_active: false,
            countries: 'Vietnam',
            countries_iso: ['VN'],
            offer_name_display: '',
          }),
        ];
        await harness.store(
          'offers',
          offer(1),
          wanted[0],
          offer(3),
          wanted[1],
          offer(5),
        );

        const found = await read(port, [offerId(2), offerId(4)]);

        for (const row of found) expectExactPortRow(row, keys);
        expect(byId(found)).toEqual(wanted.map((row) => picked(row, keys)));
      });

      it('finds an upper-case id, answers a shop listed twice once, and skips an id no shop has', async () => {
        await harness.store('offers', offer(1), offer(2), offer(3));

        await expect(
          read(port, [offerId(2).toUpperCase()]),
        ).resolves.toStrictEqual([picked(offer(2), keys)]);
        await expect(
          read(port, [offerId(3), offerId(3)]),
        ).resolves.toStrictEqual([picked(offer(3), keys)]);
        await expect(
          read(port, [NO_SUCH_ID, offerId(1)]),
        ).resolves.toStrictEqual([picked(offer(1), keys)]);
      });

      it('answers the id alone for a shop with none of these fields, and nulls as stored', async () => {
        const bare = without(offer(1), ...keys.filter((key) => key !== '_id'));
        const nulled = offer(
          2,
          Object.fromEntries(
            keys.filter((key) => key !== '_id').map((key) => [key, null]),
          ),
        );
        await harness.store('offers', bare, nulled);

        const found = await read(port, [offerId(1), offerId(2)]);

        expect(byId(found)).toStrictEqual([
          { _id: offerId(1) },
          picked(nulled, keys),
        ]);
      });

      it('answers no shop for an empty list', async () => {
        await harness.store('offers', offer(1), offer(2));

        await expect(read(port, [])).resolves.toEqual([]);
      });

      it('rejects when the store is down', async () => {
        await expect(
          read(harness.brokenPort(), [offerId(1)]),
        ).rejects.toThrow();
      });
    });
  });
}
