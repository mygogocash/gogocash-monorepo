import { Types } from 'mongoose';

import { QuestReconciliationService } from './quest-reconciliation.service';

function queryResult<T>(rows: T[]) {
  return {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockResolvedValue(rows),
  };
}

/**
 * An outbox model whose batched existence lookup
 * (`find({ source_type, source_event_id: { $in } }).select().lean()`) reports
 * the given transition ids as present.
 */
function outboxWith(present: Set<string>) {
  const lean = jest.fn();
  const find = jest.fn((filter: { source_event_id: { $in: string[] } }) => ({
    select: jest.fn(() => ({
      lean: async () => {
        lean();
        return filter.source_event_id.$in
          .filter((id) => present.has(id))
          .map((id) => ({ source_event_id: id }));
      },
    })),
  }));
  return {
    find,
    lean,
    exists: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ upsertedCount: 1 }),
  };
}

describe('QuestReconciliationService', () => {
  it('advances beyond an oldest full page whose outboxes already exist', async () => {
    const existing = Array.from({ length: 100 }, (_, index) => ({
      _id: new Types.ObjectId(index.toString(16).padStart(24, '0')),
      transition_id: `account:existing-${index}:created:v1`,
      user_id: new Types.ObjectId(),
      version: 1,
      registration_source: 'firebase_google',
      occurred_at: new Date('2026-07-17T00:00:00.000Z'),
    }));
    const missing = {
      _id: new Types.ObjectId('ffffffffffffffffffffffff'),
      transition_id: 'account:missing:created:v1',
      user_id: new Types.ObjectId(),
      version: 1,
      registration_source: 'line',
      occurred_at: new Date('2026-07-17T00:00:00.000Z'),
    };
    const accountTransitionModel = {
      find: jest
        .fn()
        .mockReturnValueOnce(queryResult(existing))
        .mockReturnValueOnce(queryResult([missing]))
        .mockReturnValueOnce(queryResult([])),
    };
    const conversionTransitionModel = {
      find: jest.fn().mockReturnValue(queryResult([])),
    };
    // Every outbox exists except the 101st transition's.
    const outboxModel = outboxWith(
      new Set(existing.map((row) => row.transition_id)),
    );
    const service = new QuestReconciliationService(
      {} as never,
      accountTransitionModel as never,
      conversionTransitionModel as never,
      {} as never,
      outboxModel as never,
      { exists: jest.fn() } as never,
      {} as never,
      {
        enabled: true,
        assertReady: jest.fn().mockResolvedValue({ supported: true }),
      } as never,
    );

    await expect(service.reconcileMissingOutbox(100)).resolves.toBe(1);
    expect(accountTransitionModel.find).toHaveBeenCalledTimes(2);
    // One batched, lean existence lookup per page instead of one per row.
    expect(outboxModel.exists).not.toHaveBeenCalled();
    expect(outboxModel.find).toHaveBeenCalledTimes(2);
    expect(outboxModel.find).toHaveBeenNthCalledWith(1, {
      source_type: 'account_registration',
      source_event_id: { $in: existing.map((row) => row.transition_id) },
    });
    expect(outboxModel.lean).toHaveBeenCalledTimes(2);
    expect(outboxModel.updateOne).toHaveBeenCalledWith(
      expect.objectContaining({ source_event_id: missing.transition_id }),
      expect.anything(),
      { upsert: true },
    );
  });

  it('never promotes the original quarantined payload without provider verification', async () => {
    const quarantineModel = {
      find: jest.fn().mockReturnValue(queryResult([])),
      updateOne: jest.fn(),
    };
    const lifecycle = { ingest: jest.fn() };
    const service = new QuestReconciliationService(
      {} as never,
      {} as never,
      {} as never,
      quarantineModel as never,
      {} as never,
      {} as never,
      lifecycle as never,
      {
        enabled: true,
        assertReady: jest.fn().mockResolvedValue({ supported: true }),
      } as never,
    );

    await expect(service.resolveAuthoritativeQuarantine(10)).resolves.toBe(0);
    expect(quarantineModel.find).toHaveBeenCalledWith({
      status: 'pending',
      authoritative_payload: { $type: 'object' },
      authoritative_verified_at: { $type: 'date' },
    });
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  it('replays only a provider-verified authoritative payload', async () => {
    const row = {
      _id: new Types.ObjectId(),
      payload: { conversion_status: 'approved', untrusted: true },
      authoritative_payload: {
        conversion_id: 99,
        conversion_status: 'rejected',
      },
      authoritative_verified_at: new Date('2026-07-17T04:00:00.000Z'),
    };
    const quarantineModel = {
      find: jest.fn().mockReturnValue(queryResult([row])),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const lifecycle = {
      ingest: jest.fn().mockResolvedValue({
        outcome: 'applied',
        source_event_id: 'conversion:verified:v2',
      }),
    };
    const service = new QuestReconciliationService(
      {} as never,
      {} as never,
      {} as never,
      quarantineModel as never,
      {} as never,
      {} as never,
      lifecycle as never,
      {
        enabled: true,
        assertReady: jest.fn().mockResolvedValue({ supported: true }),
      } as never,
    );

    await expect(service.resolveAuthoritativeQuarantine(10)).resolves.toBe(1);
    expect(lifecycle.ingest).toHaveBeenCalledWith(row.authoritative_payload, {
      adapter: 'reconciliation',
      authoritative: true,
      occurred_at: row.authoritative_verified_at,
    });
    expect(lifecycle.ingest).not.toHaveBeenCalledWith(
      row.payload,
      expect.anything(),
    );
  });

  it('dismisses a verified payload that would move a final row back to open (#3107)', async () => {
    const row = {
      _id: new Types.ObjectId(),
      payload: { conversion_status: 'pending' },
      authoritative_payload: {
        conversion_id: 99,
        conversion_status: 'pending',
      },
      authoritative_verified_at: new Date('2026-07-17T04:00:00.000Z'),
    };
    const quarantineModel = {
      find: jest.fn().mockReturnValue(queryResult([row])),
      updateOne: jest.fn().mockResolvedValue({ matchedCount: 1 }),
    };
    const lifecycle = {
      ingest: jest.fn().mockResolvedValue({
        outcome: 'ignored_regression',
        from_status: 'approved',
        to_status: 'pending',
      }),
    };
    const service = new QuestReconciliationService(
      {} as never,
      {} as never,
      {} as never,
      quarantineModel as never,
      {} as never,
      {} as never,
      lifecycle as never,
      {
        enabled: true,
        assertReady: jest.fn().mockResolvedValue({ supported: true }),
      } as never,
    );

    // Not counted as resolved, but no longer pending: left pending it would be
    // replayed every tick and hold one of the oldest-first slots forever.
    await expect(service.resolveAuthoritativeQuarantine(10)).resolves.toBe(0);
    expect(quarantineModel.updateOne).toHaveBeenCalledTimes(1);
    expect(quarantineModel.updateOne).toHaveBeenCalledWith(
      { _id: row._id, status: 'pending' },
      { $set: { status: 'dismissed', resolved_at: expect.any(Date) } },
    );
  });
});

// The 60 s tick used to re-read both transition collections from the start
// with one awaited exists() per row, on every process with task-v2 enabled.
// It now resumes from a stored high-water _id under a lease, so exactly one
// process scans, and only rows it has not scanned before.
describe('QuestReconciliationService scheduled tick', () => {
  const CURSOR_ID = 'quest-task-v2:outbox-reconciliation:v1';
  const NOW = Date.parse('2026-10-17T03:00:00.000Z');
  // Transitions younger than two minutes wait for a later tick.
  const SETTLED_BEFORE = Types.ObjectId.createFromTime(
    Math.floor((NOW - 120_000) / 1000),
  );

  function oid(n: number) {
    return new Types.ObjectId(n.toString(16).padStart(24, '0'));
  }

  function accountRow(n: number) {
    return {
      _id: oid(n),
      transition_id: `account:user-${n}:created:v1`,
      user_id: new Types.ObjectId(),
      version: 1,
      registration_source: 'line',
      occurred_at: new Date('2026-10-17T00:00:00.000Z'),
    };
  }

  function pagedModel(pages: unknown[][]) {
    const find = jest.fn();
    for (const page of pages) find.mockReturnValueOnce(queryResult(page));
    find.mockReturnValue(queryResult([]));
    return { find };
  }

  function cursorStore(
    stored: Record<string, unknown> = {},
    options: { leaseError?: unknown; foreignOwner?: boolean } = {},
  ) {
    const findOneAndUpdate = jest.fn(
      async (_filter: unknown, update: { $set: Record<string, unknown> }) => {
        if (options.leaseError) throw options.leaseError;
        return {
          _id: CURSOR_ID,
          ...stored,
          ...update.$set,
          ...(options.foreignOwner ? { owner_token: 'someone-else' } : {}),
        };
      },
    );
    const updateOne = jest.fn().mockResolvedValue({ matchedCount: 1 });
    const collection = jest.fn(() => ({ findOneAndUpdate, updateOne }));
    const ownerToken = () =>
      (findOneAndUpdate.mock.calls[0][1] as { $set: { owner_token: string } })
        .$set.owner_token;
    return {
      connection: { db: { collection } },
      collection,
      findOneAndUpdate,
      updateOne,
      ownerToken,
    };
  }

  function build(parts: {
    cursors: { connection: unknown };
    accounts?: { find: jest.Mock };
    conversions?: { find: jest.Mock };
    outbox?: ReturnType<typeof outboxWith>;
    enabled?: boolean;
  }) {
    const accounts = parts.accounts ?? pagedModel([]);
    const conversions = parts.conversions ?? pagedModel([]);
    const outbox = parts.outbox ?? outboxWith(new Set());
    const quarantine = { find: jest.fn().mockReturnValue(queryResult([])) };
    const transactions = {
      enabled: parts.enabled ?? true,
      assertReady: jest.fn().mockResolvedValue({ supported: true }),
    };
    const service = new QuestReconciliationService(
      parts.cursors.connection as never,
      accounts as never,
      conversions as never,
      quarantine as never,
      outbox as never,
      {} as never,
      { ingest: jest.fn() } as never,
      transactions as never,
    );
    return { service, accounts, conversions, outbox, quarantine, transactions };
  }

  beforeEach(() => {
    jest.spyOn(Date, 'now').mockReturnValue(NOW);
  });

  afterEach(() => jest.restoreAllMocks());

  it('given stored high-water ids > then it reads only settled transitions after them', async () => {
    const cursors = cursorStore({
      account_high_water_id: oid(500),
      conversion_high_water_id: oid(700),
    });
    const { service, accounts, conversions } = build({ cursors });

    await service.scheduledReconcile();

    expect(cursors.collection).toHaveBeenCalledWith(
      'quest_reconciliation_cursors',
    );
    expect(accounts.find).toHaveBeenCalledTimes(1);
    expect(accounts.find).toHaveBeenCalledWith({
      _id: { $gt: oid(500), $lt: SETTLED_BEFORE },
    });
    expect(conversions.find).toHaveBeenCalledWith({
      quarantined: { $ne: true },
      _id: { $gt: oid(700), $lt: SETTLED_BEFORE },
    });
  });

  it('given no stored cursor > then the first tick starts from the oldest transition', async () => {
    const cursors = cursorStore();
    const { service, accounts } = build({ cursors });

    await service.scheduledReconcile();

    expect(accounts.find).toHaveBeenCalledWith({
      _id: { $lt: SETTLED_BEFORE },
    });
  });

  it('repairs a missing outbox and advances the stored cursor past each page', async () => {
    const rows = [accountRow(501), accountRow(502), accountRow(503)];
    const cursors = cursorStore({ account_high_water_id: oid(500) });
    const outbox = outboxWith(
      new Set([rows[0], rows[2]].map((r) => r.transition_id)),
    );
    const { service } = build({
      cursors,
      accounts: pagedModel([rows]),
      outbox,
    });

    await service.scheduledReconcile();

    expect(outbox.exists).not.toHaveBeenCalled();
    expect(outbox.find).toHaveBeenCalledWith({
      source_type: 'account_registration',
      source_event_id: { $in: rows.map((r) => r.transition_id) },
    });
    expect(outbox.updateOne).toHaveBeenCalledTimes(1);
    expect(outbox.updateOne).toHaveBeenCalledWith(
      {
        source_type: 'account_registration',
        source_event_id: rows[1].transition_id,
      },
      expect.objectContaining({
        $setOnInsert: expect.objectContaining({
          event_type: 'account_created',
          aggregate_id: String(rows[1].user_id),
          status: 'pending',
        }),
      }),
      { upsert: true },
    );
    expect(cursors.updateOne).toHaveBeenCalledWith(
      { _id: CURSOR_ID, owner_token: cursors.ownerToken() },
      { $set: { account_high_water_id: oid(503) } },
    );
  });

  it('caps the pages one tick reads, leaving the rest for the next tick', async () => {
    let next = 1;
    const fullPage = () =>
      Array.from({ length: 100 }, () => accountRow(next++));
    const accounts = { find: jest.fn(() => queryResult(fullPage())) };
    const outbox = outboxWith(new Set());
    outbox.find.mockImplementation(
      (filter: { source_event_id: { $in: string[] } }) => ({
        select: jest.fn(() => ({
          lean: async () =>
            filter.source_event_id.$in.map((id) => ({ source_event_id: id })),
        })),
      }),
    );
    const cursors = cursorStore();
    const { service } = build({ cursors, accounts, outbox });

    await service.scheduledReconcile();

    expect(accounts.find).toHaveBeenCalledTimes(10);
    const advances = cursors.updateOne.mock.calls.filter(
      ([, update]) => update.$set?.account_high_water_id,
    );
    expect(advances).toHaveLength(10);
    expect(advances[9][1]).toEqual({
      $set: { account_high_water_id: oid(1000) },
    });
  });

  it('given another process holds the lease > then it reads nothing', async () => {
    for (const cursors of [
      cursorStore({}, { leaseError: { code: 11000 } }),
      cursorStore({}, { foreignOwner: true }),
    ]) {
      const { service, accounts, conversions, quarantine } = build({
        cursors,
      });

      await service.scheduledReconcile();

      expect(accounts.find).not.toHaveBeenCalled();
      expect(conversions.find).not.toHaveBeenCalled();
      expect(quarantine.find).not.toHaveBeenCalled();
      expect(cursors.updateOne).not.toHaveBeenCalled();
    }
  });

  it('takes the lease only when it is free or expired, then releases it', async () => {
    const cursors = cursorStore();
    const { service } = build({ cursors });

    await service.scheduledReconcile();

    expect(cursors.findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: CURSOR_ID,
        $or: [
          { lease_expires_at: { $lte: new Date(NOW) } },
          { lease_expires_at: { $exists: false } },
        ],
      },
      {
        $set: {
          owner_token: expect.any(String),
          lease_expires_at: new Date(NOW + 5 * 60_000),
        },
      },
      { upsert: true, returnDocument: 'after' },
    );
    expect(cursors.updateOne).toHaveBeenLastCalledWith(
      { _id: CURSOR_ID, owner_token: cursors.ownerToken() },
      { $set: { lease_expires_at: new Date(NOW) }, $unset: { owner_token: 1 } },
    );
  });

  it('given the lease is lost mid-tick > then it stops reading', async () => {
    let next = 1;
    const accounts = {
      find: jest.fn(() =>
        queryResult(Array.from({ length: 100 }, () => accountRow(next++))),
      ),
    };
    const outbox = outboxWith(new Set());
    outbox.find.mockImplementation(
      (filter: { source_event_id: { $in: string[] } }) => ({
        select: jest.fn(() => ({
          lean: async () =>
            filter.source_event_id.$in.map((id) => ({ source_event_id: id })),
        })),
      }),
    );
    const cursors = cursorStore();
    cursors.updateOne.mockResolvedValue({ matchedCount: 0 });
    const { service, conversions, quarantine } = build({
      cursors,
      accounts,
      outbox,
    });

    await service.scheduledReconcile();

    expect(accounts.find).toHaveBeenCalledTimes(1);
    expect(conversions.find).not.toHaveBeenCalled();
    expect(quarantine.find).not.toHaveBeenCalled();
  });

  it('given the scan fails > then the lease is still released', async () => {
    const cursors = cursorStore();
    const accounts = {
      find: jest.fn(() => ({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn().mockRejectedValue(new Error('mongo down')),
      })),
    };
    const { service } = build({ cursors, accounts });

    await expect(service.scheduledReconcile()).rejects.toThrow('mongo down');

    expect(cursors.updateOne).toHaveBeenLastCalledWith(
      { _id: CURSOR_ID, owner_token: cursors.ownerToken() },
      { $set: { lease_expires_at: new Date(NOW) }, $unset: { owner_token: 1 } },
    );
  });

  it('given task-v2 is disabled > then it touches nothing', async () => {
    const cursors = cursorStore();
    const { service, transactions } = build({ cursors, enabled: false });

    await service.scheduledReconcile();

    expect(transactions.assertReady).not.toHaveBeenCalled();
    expect(cursors.collection).not.toHaveBeenCalled();
  });

  /**
   * One cursor document shared by several "processes", with the semantics the
   * lease relies on: the acquire filter only matches a free or expired lease,
   * a failed match upserts and collides on `_id` (E11000), and every write is
   * conditional on the owner token. Each call yields first so concurrent ticks
   * interleave as they would against a real server.
   */
  function sharedCursorStore(initial?: Record<string, unknown>) {
    let doc: Record<string, any> | null = initial
      ? { _id: CURSOR_ID, ...initial }
      : null;
    const matches = (filter: Record<string, any>) => {
      if (!doc || filter._id !== doc._id) return false;
      if ('owner_token' in filter && doc.owner_token !== filter.owner_token) {
        return false;
      }
      if (filter.$or) {
        const now: Date = filter.$or[0].lease_expires_at.$lte;
        const expiresAt: Date | undefined = doc.lease_expires_at;
        if (expiresAt !== undefined && expiresAt > now) return false;
      }
      return true;
    };
    const collection = {
      findOneAndUpdate: jest.fn(
        async (
          filter: Record<string, any>,
          update: { $set: Record<string, unknown> },
        ) => {
          await Promise.resolve();
          if (matches(filter)) {
            Object.assign(doc!, update.$set);
            return { ...doc! };
          }
          if (doc) {
            throw Object.assign(new Error('E11000 duplicate key error'), {
              code: 11000,
            });
          }
          doc = { _id: filter._id, ...update.$set };
          return { ...doc };
        },
      ),
      updateOne: jest.fn(
        async (
          filter: Record<string, any>,
          update: {
            $set?: Record<string, unknown>;
            $unset?: Record<string, unknown>;
          },
        ) => {
          await Promise.resolve();
          if (!matches(filter)) return { matchedCount: 0 };
          Object.assign(doc!, update.$set ?? {});
          for (const field of Object.keys(update.$unset ?? {})) {
            delete doc![field];
          }
          return { matchedCount: 1 };
        },
      ),
    };
    return {
      connection: { db: { collection: () => collection } },
      collection,
      read: () => (doc ? { ...doc } : null),
    };
  }

  /** A transition model whose reads wait until `release()` is called. */
  function heldModel(rows: unknown[] = []) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return {
      find: jest.fn(() => ({
        sort: jest.fn().mockReturnThis(),
        limit: jest.fn(async () => {
          await gate;
          return rows;
        }),
      })),
      release: () => release(),
    };
  }

  async function settle() {
    for (let i = 0; i < 20; i += 1) {
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  it('given two processes tick at the same moment > then only one of them scans', async () => {
    const store = sharedCursorStore();
    const first = build({ cursors: store, accounts: heldModel() });
    const second = build({ cursors: store, accounts: heldModel() });

    const ticks = Promise.all([
      first.service.scheduledReconcile(),
      second.service.scheduledReconcile(),
    ]);
    await settle();

    // Both tried to take the lease; exactly one got it and is scanning.
    expect(store.collection.findOneAndUpdate).toHaveBeenCalledTimes(2);
    const scanning = [first, second].filter(
      (process) => process.accounts.find.mock.calls.length > 0,
    );
    expect(scanning).toHaveLength(1);
    expect(store.read()?.owner_token).toEqual(expect.any(String));

    (first.accounts as ReturnType<typeof heldModel>).release();
    (second.accounts as ReturnType<typeof heldModel>).release();
    await ticks;

    const loser = scanning[0] === first ? second : first;
    expect(loser.accounts.find).not.toHaveBeenCalled();
    expect(loser.conversions.find).not.toHaveBeenCalled();
    expect(loser.quarantine.find).not.toHaveBeenCalled();
    // The winner released the lease, so the next tick of the other process
    // takes it and scans.
    expect(store.read()?.owner_token).toBeUndefined();
    await loser.service.scheduledReconcile();
    expect(loser.accounts.find).toHaveBeenCalledTimes(1);
  });

  it('given a lease left behind by a crashed owner > then a live process takes it over once it expires', async () => {
    const store = sharedCursorStore({
      owner_token: 'crashed-worker',
      lease_expires_at: new Date(NOW + 60_000),
      account_high_water_id: oid(500),
    });
    const blocked = build({ cursors: store });

    // Still inside the crashed owner's lease: nobody else may scan.
    await blocked.service.scheduledReconcile();
    expect(blocked.accounts.find).not.toHaveBeenCalled();
    expect(store.read()?.owner_token).toBe('crashed-worker');

    // After expiry the lease is taken over and the scan resumes at the
    // stored cursor, not from the start.
    (Date.now as jest.Mock).mockReturnValue(NOW + 60_000);
    const takeover = build({ cursors: store });
    await takeover.service.scheduledReconcile();
    expect(takeover.accounts.find).toHaveBeenCalledWith({
      _id: {
        $gt: oid(500),
        $lt: Types.ObjectId.createFromTime(
          Math.floor((NOW + 60_000 - 120_000) / 1000),
        ),
      },
    });

    // The crashed owner, if it comes back, can no longer move the cursor.
    await expect(
      store.collection.updateOne(
        { _id: CURSOR_ID, owner_token: 'crashed-worker' },
        { $set: { account_high_water_id: oid(9_999) } },
      ),
    ).resolves.toEqual({ matchedCount: 0 });
    expect(store.read()?.account_high_water_id).toEqual(oid(500));
  });

  it('advances the cursor only over rows whose outbox was actually checked', async () => {
    const store = sharedCursorStore();
    const page1 = Array.from({ length: 100 }, (_, i) => accountRow(i + 1));
    const page2 = Array.from({ length: 100 }, (_, i) => accountRow(i + 101));
    const outbox = outboxWith(new Set(page1.map((row) => row.transition_id)));
    const realFind = outbox.find.getMockImplementation()!;
    outbox.find.mockImplementationOnce(realFind).mockImplementationOnce(() => {
      throw new Error('mongo timeout');
    });
    const failing = build({
      cursors: store,
      accounts: pagedModel([page1, page2]),
      outbox,
    });

    await expect(failing.service.scheduledReconcile()).rejects.toThrow(
      'mongo timeout',
    );
    // Page 1 was checked; page 2's check failed, so the cursor stops at the
    // last row of page 1 and the lease is released for the retry.
    expect(store.read()).toMatchObject({ account_high_water_id: oid(100) });
    expect(store.read()?.owner_token).toBeUndefined();

    // A failed repair insert also leaves the cursor where it was.
    const repairOutbox = outboxWith(new Set());
    repairOutbox.updateOne.mockRejectedValueOnce(new Error('write conflict'));
    const repairing = build({
      cursors: store,
      accounts: pagedModel([page2]),
      outbox: repairOutbox,
    });
    await expect(repairing.service.scheduledReconcile()).rejects.toThrow(
      'write conflict',
    );
    expect(store.read()).toMatchObject({ account_high_water_id: oid(100) });

    // The next tick resumes right after the last checked row.
    const retry = build({ cursors: store, accounts: pagedModel([page2]) });
    await retry.service.scheduledReconcile();
    expect(retry.accounts.find).toHaveBeenNthCalledWith(1, {
      _id: { $gt: oid(100), $lt: SETTLED_BEFORE },
    });
    expect(store.read()).toMatchObject({ account_high_water_id: oid(200) });

    // An empty read never moves the cursor (it is not pushed to the settle
    // bound just because nothing was found).
    const idle = build({ cursors: store });
    await idle.service.scheduledReconcile();
    expect(store.read()).toMatchObject({ account_high_water_id: oid(200) });
  });
});
