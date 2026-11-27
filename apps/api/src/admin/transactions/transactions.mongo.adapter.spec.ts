import { Types } from 'mongoose';

import { systemFlagMongoMatch } from 'src/common/transaction-flag-source';

import { TRANSACTION_FLAG_MARKET_BACKFILL_FILTER } from './transaction-flag-market-backfill';
import { MongoTransactionsAdapter } from './transactions.mongo.adapter';

/**
 * #6405 Part 2: the calls `MongoTransactionsAdapter` sends, on stand-ins that
 * keep each call and chain step, in CI. Each call is the one
 * `TransactionsService` or the flag-market backfill sent before the move:
 * filters, updates, projections and options are compared as JSON text, so
 * their key order is pinned too, and ids are checked to be ObjectIds. The
 * contract pins what the calls answer.
 */
const CONVERSION = 'c00000000000000000000001';
const WITHDRAWAL = 'd00000000000000000000001';
const NOTE = 'Synthetic note';

type Step = [string, ...unknown[]];
type Call = { method: string; args: unknown[]; steps: Step[] };

/** What `cursor()` answers on every stand-in. */
const CURSOR = { [Symbol.asyncIterator]: async function* () {} };

/**
 * A model stand-in: every call answers a query that logs its steps. `exec`
 * resolves `answer`; awaiting the query itself (no `exec`) logs `then` and
 * resolves `answer` too.
 */
function standIn(answer: unknown = null) {
  const calls: Call[] = [];
  const model = new Proxy(
    {},
    {
      get:
        (_target, method) =>
        (...args: unknown[]) => {
          const call: Call = { method: String(method), args, steps: [] };
          calls.push(call);
          const query: Record<string, unknown> = {
            exec: async () => {
              call.steps.push(['exec']);
              return answer;
            },
            cursor: (...stepArgs: unknown[]) => {
              call.steps.push(['cursor', ...stepArgs]);
              return CURSOR;
            },
            then: (
              resolve: (value: unknown) => unknown,
              reject: (error: unknown) => unknown,
            ) => {
              call.steps.push(['then']);
              return Promise.resolve(answer).then(resolve, reject);
            },
          };
          for (const step of ['sort', 'limit', 'lean']) {
            query[step] = (...stepArgs: unknown[]) => {
              call.steps.push([step, ...stepArgs]);
              return query;
            };
          }
          return query;
        },
    },
  );
  return { model, calls };
}

const text = (value: unknown) => JSON.stringify(value);

function adapterOver(answer: unknown = null) {
  const conversions = standIn(answer);
  const withdrawals = standIn(answer);
  const accounts = standIn(answer);
  const events = standIn(answer);
  const adapter = new MongoTransactionsAdapter(
    conversions.model as never,
    withdrawals.model as never,
    accounts.model as never,
    events.model as never,
  );
  return { adapter, conversions, withdrawals, accounts, events };
}

/** The one call the adapter sent, after checking no other model was reached. */
function onlyCall(
  reached: { calls: Call[] },
  ...untouched: Array<{ calls: Call[] }>
): Call {
  for (const other of untouched) expect(other.calls).toEqual([]);
  expect(reached.calls).toHaveLength(1);
  return reached.calls[0];
}

describe('MongoTransactionsAdapter calls (#6405 Part 2)', () => {
  describe('the lists and counts', () => {
    it('listConversions: find(filter), newest purchase first, at most the limit, lean, exec; the filter object as given', async () => {
      const rows = [{ _id: 'row' }];
      const { adapter, conversions, withdrawals, accounts, events } =
        adapterOver(rows);
      const filter = { market: { $in: ['TH', null] } };
      await expect(adapter.listConversions(filter, 40)).resolves.toBe(rows);
      const call = onlyCall(conversions, withdrawals, accounts, events);
      expect(call.method).toBe('find');
      expect(call.args).toHaveLength(1);
      expect(call.args[0]).toBe(filter);
      expect(call.steps).toEqual([
        ['sort', { datetime_conversion: -1 }],
        ['limit', 40],
        ['lean'],
        ['exec'],
      ]);
      expect(text(call.steps[0][1])).toBe(text({ datetime_conversion: -1 }));
    });

    it('countConversions: countDocuments(filter), exec; the filter object as given', async () => {
      const { adapter, conversions, withdrawals, accounts, events } =
        adapterOver(3);
      const filter = { market: 'TH' };
      await expect(adapter.countConversions(filter)).resolves.toBe(3);
      const call = onlyCall(conversions, withdrawals, accounts, events);
      expect(call.method).toBe('countDocuments');
      expect(call.args).toEqual([filter]);
      expect(call.args[0]).toBe(filter);
      expect(call.steps).toEqual([['exec']]);
    });

    it('listWithdrawals: find(filter), newest request first, at most the limit, lean, exec', async () => {
      const rows = [{ _id: 'row' }];
      const { adapter, conversions, withdrawals, accounts, events } =
        adapterOver(rows);
      const filter = { status: 'pending' };
      await expect(adapter.listWithdrawals(filter, 21)).resolves.toBe(rows);
      const call = onlyCall(withdrawals, conversions, accounts, events);
      expect(call.method).toBe('find');
      expect(call.args).toHaveLength(1);
      expect(call.args[0]).toBe(filter);
      expect(call.steps).toEqual([
        ['sort', { createdAt: -1 }],
        ['limit', 21],
        ['lean'],
        ['exec'],
      ]);
    });

    it('countWithdrawals: countDocuments(filter), exec', async () => {
      const { adapter, conversions, withdrawals, accounts, events } =
        adapterOver(2);
      const filter = { status: 'pending' };
      await expect(adapter.countWithdrawals(filter)).resolves.toBe(2);
      const call = onlyCall(withdrawals, conversions, accounts, events);
      expect(call.method).toBe('countDocuments');
      expect(call.args).toEqual([filter]);
      expect(call.args[0]).toBe(filter);
      expect(call.steps).toEqual([['exec']]);
    });
  });

  describe.each([
    ['conversion', CONVERSION, 'conversions'],
    ['withdrawal', WITHDRAWAL, 'withdrawals'],
  ] as const)('the %s reads by id', (kind, hex, own) => {
    it('findTransaction: findById(the ObjectId), lean, exec, on its own model only', async () => {
      const row = { _id: 'row' };
      const stands = adapterOver(row);
      const other = own === 'conversions' ? 'withdrawals' : 'conversions';
      await expect(
        stands.adapter.findTransaction(kind, hex.toUpperCase()),
      ).resolves.toBe(row);
      const call = onlyCall(
        stands[own],
        stands[other],
        stands.accounts,
        stands.events,
      );
      expect(call.method).toBe('findById');
      expect(call.args).toHaveLength(1);
      expect(call.args[0]).toBeInstanceOf(Types.ObjectId);
      expect((call.args[0] as Types.ObjectId).toHexString()).toBe(hex);
      expect(call.steps).toEqual([['lean'], ['exec']]);
    });

    it('findRowMarket: findById(the ObjectId, { market: 1 }), lean, exec, on its own model only', async () => {
      const stands = adapterOver({ _id: 'row', market: 'TH' });
      const other = own === 'conversions' ? 'withdrawals' : 'conversions';
      await stands.adapter.findRowMarket(kind, hex);
      const call = onlyCall(
        stands[own],
        stands[other],
        stands.accounts,
        stands.events,
      );
      expect(call.method).toBe('findById');
      expect(call.args).toHaveLength(2);
      expect(call.args[0]).toBeInstanceOf(Types.ObjectId);
      expect((call.args[0] as Types.ObjectId).toHexString()).toBe(hex);
      expect(text(call.args[1])).toBe(text({ market: 1 }));
      expect(call.steps).toEqual([['lean'], ['exec']]);
    });
  });

  describe('the personal-data reads and the probes', () => {
    it('findConversionPeople: find(filter, { user_id: 1, aff_sub1: 1 }), lean, exec', async () => {
      const { adapter, conversions, withdrawals, accounts, events } =
        adapterOver([]);
      const filter = { $and: [{ _id: { $in: [] } }] };
      await adapter.findConversionPeople(filter);
      const call = onlyCall(conversions, withdrawals, accounts, events);
      expect(call.method).toBe('find');
      expect(call.args).toHaveLength(2);
      expect(call.args[0]).toBe(filter);
      expect(text(call.args[1])).toBe(text({ user_id: 1, aff_sub1: 1 }));
      expect(call.steps).toEqual([['lean'], ['exec']]);
    });

    it('findWithdrawalPeople: find(filter, { user_id: 1 }), lean, exec', async () => {
      const { adapter, conversions, withdrawals, accounts, events } =
        adapterOver([]);
      const filter = { $and: [{ _id: { $in: [] } }] };
      await adapter.findWithdrawalPeople(filter);
      const call = onlyCall(withdrawals, conversions, accounts, events);
      expect(call.method).toBe('find');
      expect(call.args).toHaveLength(2);
      expect(call.args[0]).toBe(filter);
      expect(text(call.args[1])).toBe(text({ user_id: 1 }));
      expect(call.steps).toEqual([['lean'], ['exec']]);
    });

    it.each([
      ['probeConversions', 'conversions', 'withdrawals'],
      ['probeWithdrawals', 'withdrawals', 'conversions'],
    ] as const)(
      '%s: find(filter, { _id: 1 }), limit(1), lean, exec',
      async (method, own, other) => {
        const stands = adapterOver([]);
        const filter = { $and: [{ market: 'TH' }] };
        await stands.adapter[method](filter);
        const call = onlyCall(
          stands[own],
          stands[other],
          stands.accounts,
          stands.events,
        );
        expect(call.method).toBe('find');
        expect(call.args).toHaveLength(2);
        expect(call.args[0]).toBe(filter);
        expect(text(call.args[1])).toBe(text({ _id: 1 }));
        expect(call.steps).toEqual([['limit', 1], ['lean'], ['exec']]);
      },
    );

    it('findMyCashbackAccounts: find({ buyerId: { $in } }, { buyerId: 1 }), lean, exec', async () => {
      const { adapter, conversions, withdrawals, accounts, events } =
        adapterOver([]);
      await adapter.findMyCashbackAccounts(['TMN.0812', 'tmn.0812']);
      const call = onlyCall(accounts, conversions, withdrawals, events);
      expect(call.method).toBe('find');
      expect(call.args).toHaveLength(2);
      expect(text(call.args[0])).toBe(
        text({ buyerId: { $in: ['TMN.0812', 'tmn.0812'] } }),
      );
      expect(text(call.args[1])).toBe(text({ buyerId: 1 }));
      expect(call.steps).toEqual([['lean'], ['exec']]);
    });
  });

  describe.each([
    ['conversion', CONVERSION, 'conversions'],
    ['withdrawal', WITHDRAWAL, 'withdrawals'],
  ] as const)('the %s flag writes', (kind, hex, own) => {
    const other = own === 'conversions' ? 'withdrawals' : 'conversions';
    const write = async (
      send: (adapter: MongoTransactionsAdapter) => Promise<unknown>,
    ) => {
      const row = { _id: 'row' };
      const stands = adapterOver(row);
      await expect(send(stands.adapter)).resolves.toBe(row);
      const call = onlyCall(
        stands[own],
        stands[other],
        stands.accounts,
        stands.events,
      );
      expect(call.method).toBe('findOneAndUpdate');
      expect(call.args).toHaveLength(3);
      const [filter, update, options] = call.args as Array<
        Record<string, unknown>
      >;
      expect(filter._id).toBeInstanceOf(Types.ObjectId);
      expect((filter._id as Types.ObjectId).toHexString()).toBe(hex);
      expect(text(options)).toBe(text({ returnDocument: 'after' }));
      expect(call.steps).toEqual([['lean'], ['exec']]);
      return { filter, update };
    };

    it("flagIfNotFlagged: the compare-and-set on a row not flagged, with the admin's source", async () => {
      const { filter, update } = await write((adapter) =>
        adapter.flagIfNotFlagged(kind, hex, NOTE),
      );
      expect(text(filter)).toBe(text({ _id: hex, flagged: { $ne: true } }));
      expect(text(update)).toBe(
        text({
          $set: {
            flagged: true,
            admin_flag_reason: NOTE,
            admin_flag_reason_flagged: true,
            flag_source: 'admin',
          },
        }),
      );
    });

    it('writeFlagNote: the note alone, by id, never the source', async () => {
      const { filter, update } = await write((adapter) =>
        adapter.writeFlagNote(kind, hex, NOTE),
      );
      expect(text(filter)).toBe(text({ _id: hex }));
      expect(text(update)).toBe(
        text({
          $set: {
            flagged: true,
            admin_flag_reason: NOTE,
            admin_flag_reason_flagged: true,
          },
        }),
      );
    });

    it('removeFlag without the guard: by id, the note with the flag off, and the source unset', async () => {
      const { filter, update } = await write((adapter) =>
        adapter.removeFlag(kind, hex, NOTE, { refuseSystemFlag: false }),
      );
      expect(text(filter)).toBe(text({ _id: hex }));
      expect(text(update)).toBe(
        text({
          $set: {
            flagged: false,
            admin_flag_reason: NOTE,
            admin_flag_reason_flagged: false,
          },
          $unset: { flag_source: 1 },
        }),
      );
    });

    it("removeFlag with the guard: by id and not the system's flag ($nor), the same update", async () => {
      const { filter, update } = await write((adapter) =>
        adapter.removeFlag(kind, hex, NOTE, { refuseSystemFlag: true }),
      );
      expect(Object.keys(filter)).toEqual(['_id', '$nor']);
      expect(filter.$nor).toEqual([systemFlagMongoMatch()]);
      expect(text(filter)).toBe(
        text({ _id: hex, $nor: [systemFlagMongoMatch()] }),
      );
      expect(text(update)).toBe(
        text({
          $set: {
            flagged: false,
            admin_flag_reason: NOTE,
            admin_flag_reason_flagged: false,
          },
          $unset: { flag_source: 1 },
        }),
      );
    });
  });

  describe('the flag-market backfill', () => {
    it('flagEventsWithoutMarket: find(the backfill filter, its three fields), lean, cursor (streamed, never exec)', () => {
      const { adapter, conversions, withdrawals, accounts, events } =
        adapterOver();
      expect(adapter.flagEventsWithoutMarket()).toBe(CURSOR);
      const call = onlyCall(events, conversions, withdrawals, accounts);
      expect(call.method).toBe('find');
      expect(call.args).toHaveLength(2);
      expect(call.args[0]).toBe(TRANSACTION_FLAG_MARKET_BACKFILL_FILTER);
      expect(text(call.args[1])).toBe(
        text({ _id: 1, entity_type: 1, entity_id: 1 }),
      );
      expect(call.steps).toEqual([['lean'], ['cursor']]);
    });

    it.each([
      [{ modifiedCount: 1 }, true],
      [{ modifiedCount: 0 }, false],
      [{ modifiedCount: 2 }, false],
      [{}, false],
    ])(
      'stampFlagEventMarket: updateOne({ _id, market absent }, { $set }), awaited as it is; %j answers %s',
      async (result, stamped) => {
        const { adapter, conversions, withdrawals, accounts, events } =
          adapterOver(result);
        const eventId = new Types.ObjectId('e00000000000000000000001');
        await expect(
          adapter.stampFlagEventMarket(eventId, ['TH', 'VN']),
        ).resolves.toBe(stamped);
        const call = onlyCall(events, conversions, withdrawals, accounts);
        expect(call.method).toBe('updateOne');
        expect(call.args).toHaveLength(2);
        const [filter, update] = call.args as Array<Record<string, unknown>>;
        expect(filter._id).toBe(eventId);
        expect(text(filter)).toBe(
          text({ _id: eventId, 'metadata.market': { $exists: false } }),
        );
        expect(text(update)).toBe(
          text({ $set: { 'metadata.market': ['TH', 'VN'] } }),
        );
        expect(call.steps).toEqual([['then']]);
      },
    );
  });
});
