import { MongoTransactionAdapter } from 'src/data-access/transaction.mongo.adapter';
import type { TransactionToken } from 'src/data-access/transaction.port';

import { MongoPartnerListsAdapter } from './partner-lists.mongo.adapter';
import type { PartnerListAcceptance } from './partner-lists.port';

/**
 * #6402 Part 31: what `MongoPartnerListsAdapter` sends, call for call, as
 * `PartnerListsService` sent it before the move: each method's model call,
 * its arguments (key order included), its chain and its `.exec()`, read off a
 * stand-in that records them. The answer of each call is handed back as the
 * model gave it, and a model's error reaches the caller unchanged.
 */
type Call = { method: string; args: unknown[]; chain: string[] };

function recordingModel(answers: {
  find?: unknown;
  findOne?: unknown;
  updateOne?: unknown;
  error?: Error;
}) {
  const calls: Call[] = [];
  const query = (call: Call, answer: unknown) => {
    const chain = {
      lean: (...args: unknown[]) => {
        call.chain.push(`lean(${args.length})`);
        return chain;
      },
      exec: () => {
        call.chain.push('exec');
        return answers.error
          ? Promise.reject(answers.error)
          : Promise.resolve(answer);
      },
    };
    return chain;
  };
  const model = {
    find: (...args: unknown[]) => {
      const call = { method: 'find', args, chain: [] as string[] };
      calls.push(call);
      return query(call, answers.find);
    },
    findOne: (...args: unknown[]) => {
      const call = { method: 'findOne', args, chain: [] as string[] };
      calls.push(call);
      return query(call, answers.findOne);
    },
    updateOne: (...args: unknown[]) => {
      const call = { method: 'updateOne', args, chain: [] as string[] };
      calls.push(call);
      return query(call, answers.updateOne);
    },
  };
  return { model, calls };
}

/** A session stand-in, and the transaction port over a connection that opens it. */
function aRun() {
  const session = {
    withTransaction: jest.fn(async (fn: () => Promise<unknown>) => fn()),
    endSession: jest.fn().mockResolvedValue(undefined),
  };
  const transactions = new MongoTransactionAdapter({
    startSession: jest.fn().mockResolvedValue(session),
  } as never);
  return { session, transactions };
}

const REFUSED_AT = new Date('2026-11-12T00:00:00.000Z');
const ACCEPTED_AT = new Date('2026-11-15T05:00:00.000Z');
const ACCEPTANCE: PartnerListAcceptance = {
  refusedAt: REFUSED_AT,
  refusedCount: 300,
  previousCount: 500,
  acceptedAt: ACCEPTED_AT,
  acceptedById: 'synthetic-admin-1',
  acceptedByLabel: 'synthetic-admin-1@example.invalid',
  reason: 'Checked with the partner: the smaller list is real',
};

describe('MongoPartnerListsAdapter call shapes (#6402 Part 31)', () => {
  it('reads the named partners with find({ _id: { $in } }), lean, run by exec, and hands the rows over as given', async () => {
    const rows = [{ _id: 'involve', last_good_count: 1 }];
    const { model, calls } = recordingModel({ find: rows });
    const adapter = new MongoPartnerListsAdapter(model as never);
    const sources = ['involve', 'optimise'] as const;

    const answer = await adapter.listBaselines(sources);

    expect(answer).toBe(rows);
    expect(calls).toEqual([
      {
        method: 'find',
        args: [{ _id: { $in: ['involve', 'optimise'] } }],
        chain: ['lean(0)', 'exec'],
      },
    ]);
    // A copy of the list, not the caller's own array.
    const filter = calls[0].args[0] as { _id: { $in: unknown } };
    expect(filter._id.$in).not.toBe(sources);
  });

  it('reads one partner with findOne({ _id }, null, undefined) outside a run', async () => {
    const row = { _id: 'optimise' };
    const { model, calls } = recordingModel({ findOne: row });
    const adapter = new MongoPartnerListsAdapter(model as never);

    expect(await adapter.readBaseline('optimise', null)).toBe(row);
    expect(calls).toEqual([
      {
        method: 'findOne',
        args: [{ _id: 'optimise' }, null, undefined],
        chain: ['lean(0)', 'exec'],
      },
    ]);
    expect(calls[0].args).toHaveLength(3);
  });

  it("reads one partner with the run's session inside a run", async () => {
    const { model, calls } = recordingModel({ findOne: null });
    const adapter = new MongoPartnerListsAdapter(model as never);
    const { session, transactions } = aRun();

    expect(
      await transactions.run((tx) => adapter.readBaseline('optimise', tx)),
    ).toBeNull();
    expect(calls).toHaveLength(1);
    expect(calls[0].args[0]).toEqual({ _id: 'optimise' });
    expect(calls[0].args[1]).toBeNull();
    expect(calls[0].args[2]).toEqual({ session });
    expect((calls[0].args[2] as { session: unknown }).session).toBe(session);
  });

  it("sends the accept as today's guarded updateOne, in the run's session, and answers accepted for one matched row", async () => {
    const { model, calls } = recordingModel({
      updateOne: { acknowledged: true, matchedCount: 1, modifiedCount: 1 },
    });
    const adapter = new MongoPartnerListsAdapter(model as never);
    const { session, transactions } = aRun();

    const answer = await transactions.run((tx: TransactionToken) =>
      adapter.acceptRefusedList('optimise', ACCEPTANCE, tx),
    );

    expect(answer).toBe('accepted');
    expect(calls).toHaveLength(1);
    const [filter, update, options] = calls[0].args as [
      Record<string, unknown>,
      { $set: Record<string, unknown> },
      { session: unknown },
    ];
    expect(calls[0].args).toHaveLength(3);
    expect(calls[0].chain).toEqual(['exec']);
    expect(filter).toEqual({
      _id: 'optimise',
      last_refused_at: REFUSED_AT,
      last_refused_count: 300,
      last_refused_why: 'short_list',
      $or: [{ last_good_at: null }, { last_good_at: { $lt: REFUSED_AT } }],
    });
    expect(Object.keys(filter)).toEqual([
      '_id',
      'last_refused_at',
      'last_refused_count',
      'last_refused_why',
      '$or',
    ]);
    expect(Object.keys(update)).toEqual(['$set']);
    expect(update.$set).toEqual({
      last_good_count: 300,
      last_good_at: REFUSED_AT,
      accepted_count: 300,
      accepted_previous_count: 500,
      accepted_refused_at: REFUSED_AT,
      accepted_at: ACCEPTED_AT,
      accepted_by_id: 'synthetic-admin-1',
      accepted_by_label: 'synthetic-admin-1@example.invalid',
      accepted_reason: 'Checked with the partner: the smaller list is real',
    });
    // The service's key order, as the update reaches the wire.
    expect(Object.keys(update.$set)).toEqual([
      'last_good_count',
      'last_good_at',
      'accepted_count',
      'accepted_previous_count',
      'accepted_refused_at',
      'accepted_at',
      'accepted_by_id',
      'accepted_by_label',
      'accepted_reason',
    ]);
    expect(Object.keys(options)).toEqual(['session']);
    expect(options.session).toBe(session);
  });

  it("cuts the admin's id to 128 characters and the label to 320, as the service did", async () => {
    const { model, calls } = recordingModel({
      updateOne: { matchedCount: 1 },
    });
    const adapter = new MongoPartnerListsAdapter(model as never);
    const { transactions } = aRun();
    await transactions.run((tx) =>
      adapter.acceptRefusedList(
        'optimise',
        {
          ...ACCEPTANCE,
          acceptedById: 'i'.repeat(129),
          acceptedByLabel: 'l'.repeat(321),
        },
        tx,
      ),
    );
    const { $set } = calls[0].args[1] as { $set: Record<string, string> };
    expect($set.accepted_by_id).toBe('i'.repeat(128));
    expect($set.accepted_by_label).toBe('l'.repeat(320));
  });

  it.each([
    [0, 'stale'],
    [1, 'accepted'],
  ])('answers for %i matched rows: %s', async (matchedCount, expected) => {
    const { model } = recordingModel({ updateOne: { matchedCount } });
    const adapter = new MongoPartnerListsAdapter(model as never);
    const { transactions } = aRun();
    expect(
      await transactions.run((tx) =>
        adapter.acceptRefusedList('optimise', ACCEPTANCE, tx),
      ),
    ).toBe(expected);
  });

  it("lets each call's error through unchanged", async () => {
    const down = new Error('the store is down');
    const { model } = recordingModel({ error: down });
    const adapter = new MongoPartnerListsAdapter(model as never);
    await expect(adapter.listBaselines(['involve'])).rejects.toBe(down);
    await expect(adapter.readBaseline('involve', null)).rejects.toBe(down);
    const { transactions } = aRun();
    await expect(
      transactions.run((tx) => adapter.readBaseline('involve', tx)),
    ).rejects.toBe(down);
    await expect(
      transactions.run((tx) =>
        adapter.acceptRefusedList('involve', ACCEPTANCE, tx),
      ),
    ).rejects.toBe(down);
  });

  it('refuses a token that is not a MongoDB run token, before it reaches the model', async () => {
    const { model, calls } = recordingModel({ findOne: null });
    const adapter = new MongoPartnerListsAdapter(model as never);
    const stranger = { kind: 'transaction-token' } as const;
    await expect(adapter.readBaseline('involve', stranger)).rejects.toThrow(
      'not a MongoDB transaction token',
    );
    await expect(
      adapter.acceptRefusedList('involve', ACCEPTANCE, stranger),
    ).rejects.toThrow('not a MongoDB transaction token');
    expect(calls).toEqual([]);
  });
});
