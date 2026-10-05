import { randomUUID } from 'node:crypto';

import mongoose, { Connection, Model } from 'mongoose';

import type { OpsAlertService } from 'src/ops-alert/ops-alert.service';

import {
  SolanaRailState,
  SolanaRailStateSchema,
} from './schemas/solana-rail-state.schema';
import { SolanaHaltLatchService } from './solana-halt-latch.service';

const mongoTestUri = process.env.MONGO_TEST_URI;
const describeWithMongo = mongoTestUri ? describe : describe.skip;

const cause = (key: string) => ({
  key,
  reason: key.split(':')[0],
  evidence: { slot: '1' },
  setBy: 'config_pin_check',
});

/**
 * #2985 — the halt latch (contract v0 §7.8) against a real MongoDB. Its
 * safety rests on server behaviour the unit specs can only mock: a lost
 * upsert surfacing as a duplicate key and falling through to step 2, the
 * `causes.key` guard deduplicating under a race, and the clear CAS refusing
 * a version that moved. So the races run for real.
 */
describeWithMongo('Solana halt latch real-Mongo contract', () => {
  let connection: Connection;
  let model: Model<SolanaRailState>;
  let dispatch: jest.Mock;
  let latch: SolanaHaltLatchService;

  beforeAll(async () => {
    connection = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_solana_latch_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    model = connection.model<SolanaRailState>(
      SolanaRailState.name,
      SolanaRailStateSchema,
    );
    await model.init();
  });

  beforeEach(async () => {
    await model.deleteMany({});
    dispatch = jest.fn().mockResolvedValue(undefined);
    latch = new SolanaHaltLatchService(model, {
      dispatch,
    } as unknown as OpsAlertService);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  it('records every one of many concurrent distinct causes, exactly one as first', async () => {
    const keys = Array.from({ length: 12 }, (_, i) => `receipt_mismatch:w${i}`);
    const results = await Promise.all(
      keys.map((k) => latch.recordCause(cause(k))),
    );

    expect(results.filter((r) => r.recorded)).toHaveLength(12);
    expect(results.filter((r) => r.first)).toHaveLength(1);
    const doc = await model.findById('halt').lean();
    expect(doc?.halted).toBe(true);
    expect(doc?.version).toBe(12);
    expect(doc?.causes?.map((c) => c.key).sort()).toEqual([...keys].sort());
    expect(dispatch).toHaveBeenCalledTimes(12);
    expect(await latch.isHalted()).toBe(true);
  });

  it('records a cause raced against itself exactly once', async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, () =>
        latch.recordCause(cause('vault_config_changed:admin')),
      ),
    );

    expect(results.filter((r) => r.recorded)).toHaveLength(1);
    const doc = await model.findById('halt').lean();
    expect(doc?.causes).toHaveLength(1);
    expect(doc?.version).toBe(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('refuses a clear on a stale version, clears on the current one, and re-latches', async () => {
    await latch.recordCause(cause('receipt_mismatch:w1'));
    await latch.recordCause(cause('receipt_mismatch:w2'));
    const seen = await model.findById('halt').lean();
    expect(seen?.version).toBe(2);

    // A cause lands after the operator read version 2.
    await latch.recordCause(cause('receipt_mismatch:w3'));
    const stale = await latch.clear({
      acknowledgedVersion: 2,
      clearedBy: 'admin@test',
      clearReason: 'reviewed',
    });
    expect(stale.cleared).toBe(false);
    expect(await latch.isHalted()).toBe(true);

    const fresh = await latch.clear({
      acknowledgedVersion: 3,
      clearedBy: 'admin@test',
      clearReason: 'reviewed',
    });
    expect(fresh.cleared).toBe(true);
    const cleared = await model.findById('halt').lean();
    expect(cleared?.halted).toBe(false);
    expect(cleared?.causes).toEqual([]);
    expect(cleared?.last_cleared_causes?.map((c) => c.key)).toEqual([
      'receipt_mismatch:w1',
      'receipt_mismatch:w2',
      'receipt_mismatch:w3',
    ]);
    expect(cleared?.version).toBe(4);
    expect(await latch.isHalted()).toBe(false);

    // A condition that still holds re-latches as a new first cause.
    const again = await latch.recordCause(cause('receipt_mismatch:w1'));
    expect(again).toEqual({ recorded: true, first: true });
    expect(await latch.isHalted()).toBe(true);
  });

  it('records concurrent causes racing a clear without losing any', async () => {
    await latch.recordCause(cause('receipt_mismatch:w0'));
    const [, ...results] = await Promise.all([
      latch.clear({
        acknowledgedVersion: 1,
        clearedBy: 'admin@test',
        clearReason: 'reviewed',
      }),
      ...Array.from({ length: 6 }, (_, i) =>
        latch.recordCause(cause(`foreign_receipt:r${i}`)),
      ),
    ]);

    // Every new cause is recorded in either the cleared or the live set, and
    // the latch ends set, because each of them halts the rail.
    expect(results.every((r) => r.recorded)).toBe(true);
    const doc = await model.findById('halt').lean();
    const recordedKeys = [
      ...(doc?.causes ?? []),
      ...(doc?.last_cleared_causes ?? []),
    ].map((c) => c.key);
    for (let i = 0; i < 6; i += 1) {
      expect(recordedKeys).toContain(`foreign_receipt:r${i}`);
    }
    expect(doc?.halted).toBe(true);
  });

  it('fails closed when the latch cannot be read', async () => {
    const closed = await mongoose
      .createConnection(mongoTestUri as string, {
        dbName: `gogocash_solana_latch_closed_${randomUUID().replaceAll('-', '')}`,
      })
      .asPromise();
    const closedModel = closed.model<SolanaRailState>(
      SolanaRailState.name,
      SolanaRailStateSchema,
    );
    await closed.close();
    const unreadable = new SolanaHaltLatchService(closedModel, {
      dispatch,
    } as unknown as OpsAlertService);

    expect(await unreadable.isHalted()).toBe(true);
  });
});
