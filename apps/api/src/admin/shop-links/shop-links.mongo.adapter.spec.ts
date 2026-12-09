import { Types } from 'mongoose';

import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';

import { shopOrderCountsPipeline } from './shop-link-order-counts';
import { MongoShopLinksAdapter } from './shop-links.mongo.adapter';

/**
 * #6402 Part 30: the calls `MongoShopLinksAdapter` sends, on stand-ins that
 * keep each call and chain step, in CI. Filters are compared as JSON text, so
 * their key order is the one the services built before the move; ids, regular
 * expressions and dates are checked by type and value. The contract pins what
 * the calls answer; the recorded suite pins the commands on a real server.
 */
const PROGRAMME_FIELDS =
  'offer_name offer_name_display source countries countries_iso is_global merchant_domains disabled status partner_availability cashback_allowed';
const EXISTING_FIELDS =
  'source involve_shop_id shop_key shop_name shop_url offer_id cashback_rate logo_url xtra_valid_from xtra_valid_until admin_edited_at';
const SOURCE_FIELDS =
  'shopId shopName shopLink shopImage cashbackRate periodStart periodEnd offerId';
const SHOP = '640230000000000000000aa1';
const OFFER = '640230000000000000000bb1';
const SINCE = new Date('2026-10-16T05:00:00.000Z');
const AT = new Date('2026-11-15T05:00:00.000Z');

type Step = [string, ...unknown[]];
type Call = { method: string; args: unknown[]; steps: Step[] };

/** A model stand-in: every call answers a chain that logs its steps and resolves `answer`. */
function standIn(answer: unknown = null) {
  const calls: Call[] = [];
  const indexes = jest.fn().mockResolvedValue([]);
  const model = new Proxy(
    {},
    {
      get: (_target, method) => {
        if (method === 'collection') return { indexes };
        return (...args: unknown[]) => {
          const call: Call = { method: String(method), args, steps: [] };
          calls.push(call);
          if (method === 'create') {
            return Promise.resolve({ toObject: () => answer });
          }
          const query: Record<string, unknown> = {
            exec: async () => {
              call.steps.push(['exec']);
              return answer;
            },
            then: (
              onFulfilled: (value: unknown) => unknown,
              onRejected: (reason: unknown) => unknown,
            ) => Promise.resolve(answer).then(onFulfilled, onRejected),
          };
          for (const step of ['select', 'sort', 'skip', 'limit', 'lean']) {
            query[step] = (...stepArgs: unknown[]) => {
              call.steps.push([step, ...stepArgs]);
              return query;
            };
          }
          return query;
        };
      },
    },
  );
  return { model, calls, indexes };
}

const text = (value: unknown) => JSON.stringify(value);

function adapterOver(answers: { shops?: unknown; offers?: unknown } = {}) {
  const shops = standIn('shops' in answers ? answers.shops : []);
  const offers = standIn('offers' in answers ? answers.offers : []);
  const conversions = standIn([]);
  const feed = standIn([]);
  const adapter = new MongoShopLinksAdapter(
    shops.model as never,
    offers.model as never,
    conversions.model as never,
    feed.model as never,
  );
  return { adapter, shops, offers, conversions, feed };
}

describe('MongoShopLinksAdapter calls (#6402 Part 30)', () => {
  it("reads the shop links' indexes for the readiness check", async () => {
    const { adapter, shops } = adapterOver();
    await adapter.uniqueIndexesReady();
    expect(shops.indexes).toHaveBeenCalledTimes(1);
    expect(shops.calls).toEqual([]);
  });

  it("builds the page's filter in the service's order, every criterion given, sorted and paged, lean", async () => {
    const { adapter, shops } = adapterOver();
    await adapter.listShopLinks(
      {
        nameContains: 'C.1',
        enabled: false,
        country: 'TH',
        marketplace: 'shopee',
      },
      { skip: 40, limit: 20 },
    );
    expect(shops.calls).toHaveLength(1);
    const [call] = shops.calls;
    expect(call.method).toBe('find');
    expect(text(call.args)).toBe(
      text([
        {
          marketplace: 'shopee',
          country: 'TH',
          enabled: false,
          shop_name: { $regex: 'C\\.1', $options: 'i' },
        },
      ]),
    );
    expect(call.steps).toEqual([
      ['sort', { enabled: -1, shop_name: 1, _id: 1 }],
      ['skip', 40],
      ['limit', 20],
      ['lean'],
    ]);
  });

  it('sends a list of markets as `$in`, and leaves out the criteria that are not given', async () => {
    const { adapter, shops } = adapterOver();
    await adapter.listShopLinks(
      { countries: ['TH', 'VN'] },
      { skip: 0, limit: 20 },
    );
    expect(text(shops.calls[0].args)).toBe(
      text([{ country: { $in: ['TH', 'VN'] } }]),
    );
  });

  it("counts the page's shops with the page's filter, and the switched-on shops with the scope and `enabled: true` last", async () => {
    const { adapter, shops } = adapterOver();
    const criteria = {
      marketplace: 'lazada' as const,
      countries: ['SG'],
      enabled: true,
      nameContains: 'shop',
    };
    await adapter.countShopLinks(criteria);
    await adapter.countEnabledShopLinks({
      marketplace: 'lazada',
      countries: ['SG'],
    });
    await adapter.countEnabledShopLinks({ country: 'TH' });
    expect(shops.calls.map((call) => call.method)).toEqual([
      'countDocuments',
      'countDocuments',
      'countDocuments',
    ]);
    expect(text(shops.calls[0].args)).toBe(
      text([
        {
          marketplace: 'lazada',
          country: { $in: ['SG'] },
          enabled: true,
          shop_name: { $regex: 'shop', $options: 'i' },
        },
      ]),
    );
    expect(text(shops.calls[1].args)).toBe(
      text([
        { marketplace: 'lazada', country: { $in: ['SG'] }, enabled: true },
      ]),
    );
    expect(text(shops.calls[2].args)).toBe(
      text([{ country: 'TH', enabled: true }]),
    );
    expect(shops.calls.every((call) => call.steps.length === 0)).toBe(true);
  });

  it('reads one shop by its id as given, lean', async () => {
    const { adapter, shops } = adapterOver({ shops: null });
    await expect(adapter.findShopLink(SHOP)).resolves.toBeNull();
    expect(shops.calls).toEqual([
      { method: 'findById', args: [SHOP], steps: [['lean']] },
    ]);
  });

  it('creates a shop from the fields as given, in their order, and answers the document as a plain object', async () => {
    const stored = { _id: new Types.ObjectId(SHOP), shop_name: 'Stored' };
    const { adapter, shops } = adapterOver({ shops: stored });
    const link = {
      shop_name: 'New',
      marketplace: 'shopee' as const,
      country: 'TH',
      shop_url: 'https://shopee.co.th/new',
      shop_key: 'shopee.co.th/new',
      offer_id: new Types.ObjectId(OFFER),
      cashback_rate: 2,
      logo_url: null,
      source: 'admin' as const,
      xtra_valid_from: null,
      xtra_valid_until: null,
      enabled: false,
      created_by: 'admin-1',
      updated_by: 'admin-1',
    };
    await expect(adapter.createShopLink(link)).resolves.toEqual({
      outcome: 'created',
      row: stored,
    });
    expect(shops.calls).toHaveLength(1);
    expect(shops.calls[0].method).toBe('create');
    expect(shops.calls[0].args).toHaveLength(1);
    expect(shops.calls[0].args[0]).toBe(link);
  });

  it('updates a shop by its stored id with `$set` of the changes as given, answering the row after the edit, lean', async () => {
    const id = new Types.ObjectId(SHOP);
    const changes = { updated_by: 'admin-2', shop_name: 'Renamed' };
    const { adapter, shops } = adapterOver({ shops: { _id: id } });
    await adapter.updateShopLink(id, changes);
    expect(shops.calls).toHaveLength(1);
    const [call] = shops.calls;
    expect(call.method).toBe('findOneAndUpdate');
    expect(call.args).toEqual([
      { _id: id },
      { $set: changes },
      { returnDocument: 'after' },
    ]);
    expect((call.args[0] as { _id: unknown })._id).toBe(id);
    expect((call.args[1] as { $set: unknown }).$set).toBe(changes);
    expect(call.steps).toEqual([['lean']]);
  });

  it('reads the programmes with the programme fields: those with merchant domains, one by id, and several by id', async () => {
    const { adapter, offers } = adapterOver({ offers: [] });
    await adapter.listProgrammesWithMerchantDomains();
    await adapter.findProgramme(OFFER);
    await adapter.findProgrammes([OFFER, SHOP]);
    expect(offers.calls).toEqual([
      {
        method: 'find',
        args: [
          { merchant_domains: { $exists: true, $ne: [] } },
          PROGRAMME_FIELDS,
        ],
        steps: [['lean']],
      },
      {
        method: 'findById',
        args: [OFFER],
        steps: [['select', PROGRAMME_FIELDS], ['lean']],
      },
      {
        method: 'find',
        args: [{ _id: { $in: [OFFER, SHOP] } }, PROGRAMME_FIELDS],
        steps: [['lean']],
      },
    ]);
  });

  it('counts the orders with the pipeline of the shop numbers and window, bounded at 3 seconds', async () => {
    const { adapter, conversions } = adapterOver();
    await adapter.countShopOrders(['1001', '1002'], SINCE);
    expect(conversions.calls).toHaveLength(1);
    const [call] = conversions.calls;
    expect(call.method).toBe('aggregate');
    expect(text(call.args)).toBe(
      text([
        shopOrderCountsPipeline(['1001', '1002'], SINCE),
        { maxTimeMS: 3000 },
      ]),
    );
    expect(call.steps).toEqual([]);
  });

  it("reads the active Shopee Xtra feed of the market by the market's spellings, in any case, with the feed fields", async () => {
    const { adapter, feed } = adapterOver();
    await adapter.listActiveXtraShops('TH');
    expect(feed.calls).toHaveLength(1);
    const [call] = feed.calls;
    const [filter, projection] = call.args as [Record<string, unknown>, string];
    expect(Object.keys(filter)).toEqual([
      'source',
      'marketplace',
      'active',
      'country',
    ]);
    expect(filter).toMatchObject({
      source: 'involve_shopeextra',
      marketplace: 'shopee',
      active: true,
    });
    expect(filter.country).toBeInstanceOf(RegExp);
    expect((filter.country as RegExp).source).toBe('^(th|thailand)$');
    expect((filter.country as RegExp).flags).toBe('i');
    expect(projection).toBe(SOURCE_FIELDS);
    expect(call.steps).toEqual([['lean']]);
  });

  it('reads nothing for a blank market, which has no spelling', async () => {
    const { adapter, feed } = adapterOver();
    await expect(adapter.listActiveXtraShops('  ')).resolves.toEqual([]);
    expect(feed.calls).toEqual([]);
  });

  it("reads the market's Shopee links with the fields the import compares", async () => {
    const { adapter, shops } = adapterOver();
    await adapter.listShopeeShopLinks('TH');
    expect(shops.calls).toEqual([
      {
        method: 'find',
        args: [{ marketplace: 'shopee', country: 'TH' }, EXISTING_FIELDS],
        steps: [['lean']],
      },
    ]);
  });

  it('writes an import in one ordered bulk write on the run session: the new links, then the changes, re-checked', async () => {
    const shops = standIn();
    const session = {
      withTransaction: async (work: () => Promise<unknown>) => work(),
      endSession: async () => undefined,
    };
    const bulkWrite = jest.fn().mockResolvedValue({
      insertedCount: 1,
      matchedCount: 1,
    });
    const adapter = new MongoShopLinksAdapter(
      { ...(shops.model as object), bulkWrite } as never,
      standIn().model as never,
      standIn().model as never,
      standIn().model as never,
    );
    const transactions = new MongoTransactionAdapter({
      startSession: async () => session,
    } as never);
    const offerId = new Types.ObjectId(OFFER);
    const linkId = new Types.ObjectId(SHOP);
    const created = {
      shop_name: 'Feed',
      shop_url: 'https://shopee.co.th/feed',
      shop_key: 'shopee.co.th/feed',
      offer_id: offerId,
      cashback_rate: 2,
      logo_url: null,
      xtra_valid_from: null,
      xtra_valid_until: AT,
      involve_shop_id: 8001,
    };
    const written = await transactions.run((tx) =>
      adapter.importXtraShops(
        {
          country: 'TH',
          create: [created],
          update: [{ id: linkId, set: { cashback_rate: 3 } }],
          importedAt: AT,
          by: 'admin-7',
        },
        tx,
      ),
    );
    expect(written).toEqual({ inserted: 1, matched: 1 });
    expect(bulkWrite).toHaveBeenCalledTimes(1);
    const [ops, options] = bulkWrite.mock.calls[0] as [
      Array<Record<string, Record<string, Record<string, unknown>>>>,
      Record<string, unknown>,
    ];
    expect(text(ops)).toBe(
      text([
        {
          insertOne: {
            document: {
              ...created,
              marketplace: 'shopee',
              country: 'TH',
              source: 'involve_xtra',
              enabled: false,
              admin_edited_at: null,
              imported_at: AT,
              created_by: 'admin-7',
              updated_by: 'admin-7',
            },
          },
        },
        {
          updateOne: {
            filter: {
              _id: linkId,
              source: 'involve_xtra',
              admin_edited_at: null,
            },
            update: {
              $set: {
                cashback_rate: 3,
                imported_at: AT,
                updated_by: 'admin-7',
              },
            },
          },
        },
      ]),
    );
    expect(ops[0].insertOne.document.offer_id).toBe(offerId);
    expect(ops[1].updateOne.filter._id).toBe(linkId);
    expect(Object.keys(options)).toEqual(['ordered', 'session']);
    expect(options.ordered).toBe(true);
    expect(options.session).toBe(session);
  });

  it('sends nothing, and answers zero and zero, for an import with nothing to write', async () => {
    const bulkWrite = jest.fn();
    const adapter = new MongoShopLinksAdapter(
      { ...(standIn().model as object), bulkWrite } as never,
      standIn().model as never,
      standIn().model as never,
      standIn().model as never,
    );
    const transactions = new MongoTransactionAdapter({
      startSession: async () => ({
        withTransaction: async (work: () => Promise<unknown>) => work(),
        endSession: async () => undefined,
      }),
    } as never);
    await expect(
      transactions.run((tx) =>
        adapter.importXtraShops(
          { country: 'TH', create: [], update: [], importedAt: AT, by: 'a' },
          tx,
        ),
      ),
    ).resolves.toEqual({ inserted: 0, matched: 0 });
    expect(bulkWrite).not.toHaveBeenCalled();
  });

  it('rejects NoSQL injection objects in findProgramme, findProgrammes, and updateShopLink', async () => {
    const findById = jest.fn();
    const find = jest.fn();
    const findOneAndUpdate = jest.fn();
    const adapter = new MongoShopLinksAdapter(
      { findOneAndUpdate } as never,
      standIn().model as never,
      { findById, find } as never,
      standIn().model as never,
    );

    await expect(adapter.findProgramme({ $ne: null } as never)).rejects.toThrow(
      /not valid/,
    );
    await expect(
      adapter.findProgrammes([{ $ne: null } as never]),
    ).rejects.toThrow(/not valid/);
    await expect(
      adapter.updateShopLink({ $ne: null }, { updated_by: 'ops' }),
    ).rejects.toThrow(/not valid/);
    await expect(
      adapter.updateShopLink(SHOP, { $set: { hacked: true } } as never),
    ).rejects.toThrow(/not valid/);
    expect(findById).not.toHaveBeenCalled();
    expect(find).not.toHaveBeenCalled();
    expect(findOneAndUpdate).not.toHaveBeenCalled();
  });
});
