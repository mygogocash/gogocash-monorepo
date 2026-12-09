import { Types } from 'mongoose';

import { MongoSearchRulesAdapter } from './search-rules.mongo.adapter';

/**
 * #6402 Part 25b: what `MongoSearchRulesAdapter` sends, call by call, against
 * main's `SearchService` (`search.service.ts` before the move, lines 124-485
 * and 616-692): the model method, every argument, the options object exactly,
 * the wire key order (as JSON text), and what is chained (`sort`, `select`,
 * `lean`, `exec`). These are the adapter's own pins; the shared contract
 * checks answers only, so a Stage 2 adapter's spec pins its own options. The
 * model stand-ins record their chain; the update answers a plain promise, as
 * the recorded race step's spy does, so anything chained on it fails here.
 */
type Chain = Array<[string, unknown[]]>;

function query(value: unknown) {
  const chain: Chain = [];
  const q = {
    chain,
    sort: (...args: unknown[]) => (chain.push(['sort', args]), q),
    select: (...args: unknown[]) => (chain.push(['select', args]), q),
    lean: (...args: unknown[]) => (chain.push(['lean', args]), q),
    exec: (...args: unknown[]) => (
      chain.push(['exec', args]),
      Promise.resolve(value)
    ),
    then: (
      onFulfilled: (v: unknown) => unknown,
      onRejected?: (e: unknown) => unknown,
    ) => Promise.resolve(value).then(onFulfilled, onRejected),
  };
  return q;
}

/** A hydrated document: its own state keys, a `_id` and a `toObject`. */
function document(fields: Record<string, unknown>) {
  return {
    $__: {},
    _doc: fields,
    get _id() {
      return fields._id;
    },
    toObject: () => ({ ...fields }),
  };
}

const ID = '6425f5000000000000000001';
const OID = new Types.ObjectId(ID);
const OTHER_ID = '6425f5000000000000000002';
const SHOP = '6425F6000000000000000ABC';

function models() {
  const rules = {
    find: jest.fn(),
    findById: jest.fn(),
    findByIdAndUpdate: jest.fn(),
    findByIdAndDelete: jest.fn(),
    create: jest.fn(),
  };
  const offers = { find: jest.fn(), findById: jest.fn() };
  const adapter = new MongoSearchRulesAdapter(rules as never, offers as never);
  return { rules, offers, adapter };
}

const ROWS = [
  { _id: OID, offer_id: 'synthetic', note: null, at: new Date(0) },
  { offer_id: 'no id first', _id: new Types.ObjectId(OTHER_ID) },
];
const ANSWERED = [
  { _id: ID, offer_id: 'synthetic', note: null, at: new Date(0) },
  { offer_id: 'no id first', _id: OTHER_ID },
];

describe('MongoSearchRulesAdapter: the calls it sends (#6402 Part 25b)', () => {
  describe.each([
    [
      'listRules',
      [],
      [
        ['sort', [{ updatedAt: -1, createdAt: -1 }]],
        ['lean', []],
      ],
    ],
    ['activeRules', [{ is_active: { $ne: false } }], [['lean', []]]],
    [
      'listBoostRules',
      [{ $or: [{ treatment: 'boost' }, { treatment: { $exists: false } }] }],
      [
        ['sort', [{ boost_weight: -1 }]],
        ['lean', []],
      ],
    ],
  ] as const)('%s', (method, args, chain) => {
    it(`sends find(${JSON.stringify(args).slice(1, -1)}) with main's chain, and awaits it`, async () => {
      const m = models();
      const q = query([]);
      m.rules.find.mockReturnValue(q);

      await m.adapter[method]();

      expect(m.rules.find.mock.calls).toEqual([args]);
      expect(JSON.stringify(m.rules.find.mock.calls[0])).toBe(
        JSON.stringify(args),
      );
      expect(q.chain).toEqual(chain);
      expect(JSON.stringify(q.chain)).toBe(JSON.stringify(chain));
      expect(m.offers.find).not.toHaveBeenCalled();
    });

    it('answers each row with every field as stored and its id as text, in its place', async () => {
      const m = models();
      m.rules.find.mockReturnValue(query(ROWS));

      const rows = await m.adapter[method]();

      expect(rows).toEqual(ANSWERED);
      expect(rows.map((row) => Object.keys(row))).toEqual(
        ANSWERED.map((row) => Object.keys(row)),
      );
    });

    it('rejects with the error of a query that cannot even be built', async () => {
      const m = models();
      const failure = new Error('cannot build');
      m.rules.find.mockImplementation(() => {
        throw failure;
      });

      await expect(m.adapter[method]()).rejects.toBe(failure);
    });
  });

  describe.each([
    [
      'rule',
      [
        ['lean', []],
        ['exec', []],
      ],
    ],
    [
      'ruleOfferId',
      [
        ['select', ['offer_id']],
        ['lean', []],
      ],
    ],
  ] as const)('%s', (method, chain) => {
    it(`sends findById(the ObjectId of the id) then ${(chain as readonly (readonly [string, readonly unknown[]])[]).map(([link]) => link).join(', ')}`, async () => {
      const m = models();
      const q = query(null);
      m.rules.findById.mockReturnValue(q);

      await expect(m.adapter[method](ID)).resolves.toBeNull();

      expect(m.rules.findById.mock.calls).toEqual([[OID]]);
      expect(m.rules.findById.mock.calls[0][0]).toBeInstanceOf(Types.ObjectId);
      expect(q.chain).toEqual(chain);
    });

    it('answers the row as stored with its id as text', async () => {
      const m = models();
      m.rules.findById.mockReturnValue(query({ offer_id: 'x', _id: OID }));

      const row = await m.adapter[method](ID);

      expect(row).toEqual({ offer_id: 'x', _id: ID });
      expect(Object.keys(row!)).toEqual(['offer_id', '_id']);
    });

    it('rejects with the error of a query that cannot even be built', async () => {
      const m = models();
      const failure = new Error('cannot build');
      m.rules.findById.mockImplementation(() => {
        throw failure;
      });

      await expect(m.adapter[method](ID)).rejects.toBe(failure);
    });
  });

  describe('adding a rule', () => {
    it('sends create(the given object itself) and answers toObject() with the id as text in its place', async () => {
      const m = models();
      const fields = { offer_id: 'synthetic', treatment: 'pinned' as const };
      m.rules.create.mockResolvedValue(
        document({ offer_id: 'synthetic', _id: OID, __v: 0 }),
      );

      const row = await m.adapter.addRule(fields);

      expect(m.rules.create.mock.calls).toHaveLength(1);
      expect(m.rules.create.mock.calls[0]).toHaveLength(1);
      expect(m.rules.create.mock.calls[0][0]).toBe(fields);
      expect(row).toEqual({ offer_id: 'synthetic', _id: ID, __v: 0 });
      expect(Object.keys(row)).toEqual(['offer_id', '_id', '__v']);
    });

    it('answers a copy of what create answered when it has no toObject, as the service did', async () => {
      const m = models();
      m.rules.create.mockResolvedValue({ _id: ID, offer_id: 'plain' });

      await expect(
        m.adapter.addRule({ offer_id: 'plain' }),
      ).resolves.toStrictEqual({ _id: ID, offer_id: 'plain' });
    });
  });

  describe('updating a rule', () => {
    it("sends findByIdAndUpdate(the ObjectId, { $set: the caller's own object }, { returnDocument: 'after' }) and chains nothing", async () => {
      const m = models();
      const fields = { keywords: ['synthetic'], is_active: false };
      m.rules.findByIdAndUpdate.mockReturnValue(
        Promise.resolve(document({ _id: OID, keywords: ['synthetic'] })),
      );

      const row = await m.adapter.updateRule(ID, fields);

      const [call] = m.rules.findByIdAndUpdate.mock.calls;
      expect(m.rules.findByIdAndUpdate.mock.calls).toHaveLength(1);
      expect(call).toHaveLength(3);
      expect(call[0]).toEqual(OID);
      expect(call[0]).toBeInstanceOf(Types.ObjectId);
      expect(Object.keys(call[1])).toEqual(['$set']);
      expect(call[1].$set).toBe(fields);
      expect(call[2]).toStrictEqual({ returnDocument: 'after' });
      expect(row).toEqual({ _id: ID, keywords: ['synthetic'] });
    });

    it('answers null when no rule has the id', async () => {
      const m = models();
      m.rules.findByIdAndUpdate.mockReturnValue(Promise.resolve(null));

      await expect(m.adapter.updateRule(ID, {})).resolves.toBeNull();
    });
  });

  describe('deleting a rule', () => {
    it('sends findByIdAndDelete(the ObjectId) alone, chains nothing, and waits for it', async () => {
      const m = models();
      let settled = false;
      m.rules.findByIdAndDelete.mockReturnValue(
        new Promise((resolve) =>
          setImmediate(() => ((settled = true), resolve(null))),
        ),
      );

      await expect(m.adapter.deleteRule(ID)).resolves.toBeUndefined();

      expect(m.rules.findByIdAndDelete.mock.calls).toEqual([[OID]]);
      expect(m.rules.findByIdAndDelete.mock.calls[0][0]).toBeInstanceOf(
        Types.ObjectId,
      );
      expect(settled).toBe(true);
    });
  });

  describe("a shop's markets by id", () => {
    it('sends findById(the id as the service gave it) then select and lean, and no exec', async () => {
      const m = models();
      const q = query(null);
      m.offers.findById.mockReturnValue(q);

      await expect(m.adapter.offerMarkets(SHOP)).resolves.toBeNull();

      expect(m.offers.findById.mock.calls).toEqual([[SHOP]]);
      expect(q.chain).toEqual([
        ['select', ['countries_iso countries']],
        ['lean', []],
      ]);
      expect(m.rules.findById).not.toHaveBeenCalled();
    });

    it('answers the row as stored with its id as text', async () => {
      const m = models();
      m.offers.findById.mockReturnValue(
        query({ _id: new Types.ObjectId(SHOP), countries_iso: ['VN'] }),
      );

      await expect(m.adapter.offerMarkets(SHOP)).resolves.toStrictEqual({
        _id: SHOP.toLowerCase(),
        countries_iso: ['VN'],
      });
    });

    it('rejects with the error of a query that cannot even be built', async () => {
      const m = models();
      const failure = new Error('cannot build');
      m.offers.findById.mockImplementation(() => {
        throw failure;
      });

      await expect(m.adapter.offerMarkets(SHOP)).rejects.toBe(failure);
    });
  });

  describe.each([
    [
      'offersWithNamesAndMarkets',
      'offer_name offer_name_display countries_iso countries',
    ],
    ['offerNames', 'offer_name offer_name_display'],
    ['offerMarketsOf', 'countries_iso countries'],
  ] as const)('the shops of %s', (method, projection) => {
    it(`sends find({ _id: { $in: the ids it was given } }) then select('${projection}') and lean`, async () => {
      const m = models();
      const q = query([]);
      m.offers.find.mockReturnValue(q);
      const ids = [SHOP, OTHER_ID];

      await m.adapter[method](ids);

      expect(m.offers.find.mock.calls).toHaveLength(1);
      const [filter, ...rest] = m.offers.find.mock.calls[0];
      expect(rest).toEqual([]);
      expect(JSON.stringify(filter)).toBe(
        JSON.stringify({ _id: { $in: [SHOP, OTHER_ID] } }),
      );
      expect(filter._id.$in).toBe(ids);
      expect(q.chain).toEqual([
        ['select', [projection]],
        ['lean', []],
      ]);
      expect(m.rules.find).not.toHaveBeenCalled();
    });

    it('answers each row with every field as stored and its id as text, in its place', async () => {
      const m = models();
      m.offers.find.mockReturnValue(query(ROWS));

      const rows = await m.adapter[method]([ID]);

      expect(rows).toEqual(ANSWERED);
      expect(rows.map((row) => Object.keys(row))).toEqual(
        ANSWERED.map((row) => Object.keys(row)),
      );
    });

    it('rejects with the error of a query that cannot even be built', async () => {
      const m = models();
      const failure = new Error('cannot build');
      m.offers.find.mockImplementation(() => {
        throw failure;
      });

      await expect(m.adapter[method]([ID])).rejects.toBe(failure);
    });
  });

  describe.each([
    [
      'listRules',
      'rules',
      'find',
      (a: MongoSearchRulesAdapter) => a.listRules(),
    ],
    [
      'activeRules',
      'rules',
      'find',
      (a: MongoSearchRulesAdapter) => a.activeRules(),
    ],
    [
      'listBoostRules',
      'rules',
      'find',
      (a: MongoSearchRulesAdapter) => a.listBoostRules(),
    ],
    ['rule', 'rules', 'findById', (a: MongoSearchRulesAdapter) => a.rule(ID)],
    [
      'ruleOfferId',
      'rules',
      'findById',
      (a: MongoSearchRulesAdapter) => a.ruleOfferId(ID),
    ],
    [
      'addRule',
      'rules',
      'create',
      (a: MongoSearchRulesAdapter) => a.addRule({ offer_id: 'x' }),
    ],
    [
      'updateRule',
      'rules',
      'findByIdAndUpdate',
      (a: MongoSearchRulesAdapter) => a.updateRule(ID, {}),
    ],
    [
      'deleteRule',
      'rules',
      'findByIdAndDelete',
      (a: MongoSearchRulesAdapter) => a.deleteRule(ID),
    ],
    [
      'offerMarkets',
      'offers',
      'findById',
      (a: MongoSearchRulesAdapter) => a.offerMarkets(SHOP),
    ],
    [
      'offersWithNamesAndMarkets',
      'offers',
      'find',
      (a: MongoSearchRulesAdapter) => a.offersWithNamesAndMarkets([SHOP]),
    ],
    [
      'offerNames',
      'offers',
      'find',
      (a: MongoSearchRulesAdapter) => a.offerNames([SHOP]),
    ],
    [
      'offerMarketsOf',
      'offers',
      'find',
      (a: MongoSearchRulesAdapter) => a.offerMarketsOf([SHOP]),
    ],
  ] as const)('%s', (_name, which, modelMethod, call) => {
    it('lets the store error reach its caller as the model threw it', async () => {
      const m = models();
      const failure = Object.assign(new Error('Path `offer_id` is required.'), {
        name: 'ValidationError',
      });
      // Lazy, as a Mongoose query is: the rejection exists only once the
      // answer is awaited, and every chained call answers the same thenable,
      // so a mutant that chains a call it lacks still meets the error.
      const thenable: Record<string, unknown> = {
        then: (
          onFulfilled: (value: unknown) => unknown,
          onRejected: (reason: unknown) => unknown,
        ) => Promise.reject(failure).then(onFulfilled, onRejected),
      };
      for (const link of ['sort', 'select', 'lean']) {
        thenable[link] = () => thenable;
      }
      thenable.exec = () => Promise.reject(failure);
      (m[which] as Record<string, jest.Mock>)[modelMethod].mockReturnValue(
        thenable,
      );

      await expect(call(m.adapter)).rejects.toBe(failure);
    });
  });

  it('rejects NoSQL injection payloads in offerMarkets, offerNames, and updateRule before querying', async () => {
    const m = models();

    await expect(
      m.adapter.offerMarkets({ $ne: null } as never),
    ).rejects.toThrow(/not valid/);
    await expect(
      m.adapter.offersWithNamesAndMarkets([{ $ne: null } as never]),
    ).rejects.toThrow(/not valid/);
    await expect(
      m.adapter.offerNames([{ $ne: null } as never]),
    ).rejects.toThrow(/not valid/);
    await expect(
      m.adapter.updateRule(ID, { $where: '1==1' } as never),
    ).rejects.toThrow(/not valid/);
    expect(m.offers.findById).not.toHaveBeenCalled();
    expect(m.offers.find).not.toHaveBeenCalled();
    expect(m.rules.findByIdAndUpdate).not.toHaveBeenCalled();
  });
});
