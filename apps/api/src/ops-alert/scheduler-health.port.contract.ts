import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  FlowHealthStamp,
  HeartbeatBeat,
  SchedulerHealthPort,
  StoredFlowHealth,
} from './scheduler-health.port';

/**
 * The contract every `SchedulerHealthPort` adapter keeps (#6401 Part 3).
 * The MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 *
 * A store failure rejects with an error whose message is not the unfinished-port
 * sentinel. A fulfilled promise fails this helper, so an adapter that swallows
 * the store error cannot pass. The red run points both ports at a stub that
 * throws that sentinel, so those tests fail on the assertion until a real
 * adapter is wired. Data is synthetic.
 */
const UNBUILT_PORT_SENTINEL = 'scheduler-health port is not built';

export interface SchedulerHealthContractHarness {
  port(): SchedulerHealthPort;
  reset(): Promise<void>;
  /** Every heartbeat, read outside the port, without `__v`. */
  storedHeartbeats(): Promise<Array<Record<string, unknown>>>;
  /** Every flow row, read outside the port, without `__v`. */
  storedFlows(): Promise<Array<Record<string, unknown>>>;
  storeHeartbeat(row: Record<string, unknown>): Promise<void>;
  storeFlow(row: Record<string, unknown>): Promise<void>;
  brokenPort(): SchedulerHealthPort;
}

const T0 = new Date('2026-11-16T05:00:00.000Z');
const T1 = new Date('2026-11-16T06:00:00.000Z');
const BOOT = new Date('2026-11-16T04:00:00.000Z');

const BEAT: HeartbeatBeat = {
  _id: 'gogocash-worker',
  owner_token: 'aaaa1111-boot',
  beat_at: T0,
  boot_at: BOOT,
};

const OK_STAMP: FlowHealthStamp = {
  last_run_at: T0,
  last_outcome: 'ok',
  last_ok_at: T0,
  last_error: null,
};

const FAILED_STAMP: FlowHealthStamp = {
  last_run_at: T1,
  last_outcome: 'failed',
  last_error: 'mongo timed out',
};

async function expectStoreFailure(run: () => Promise<unknown>): Promise<void> {
  const pending = run();
  await expect(pending).rejects.toBeInstanceOf(Error);
  await pending.catch((caught: unknown) => {
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).not.toContain(UNBUILT_PORT_SENTINEL);
  });
}

export function describeSchedulerHealthPortContract(
  name: string,
  harness: () => SchedulerHealthContractHarness,
): void {
  describe(`SchedulerHealthPort contract: ${name}`, () => {
    let h: SchedulerHealthContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('recordBeat', () => {
      it('inserts the first beat as one row, with the three fields it sets', async () => {
        await expect(h.port().recordBeat(BEAT)).resolves.toBe('written');
        const rows = await h.storedHeartbeats();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            _id: BEAT._id,
            owner_token: BEAT.owner_token,
            beat_at: BEAT.beat_at,
            boot_at: BEAT.boot_at,
          }),
        );
        expect(rows[0].createdAt).toBeInstanceOf(Date);
        expect(rows[0].updatedAt).toBeInstanceOf(Date);
      });

      it('updates the same service row and keeps a single document', async () => {
        const port = h.port();
        await expect(port.recordBeat(BEAT)).resolves.toBe('written');
        const [first] = await h.storedHeartbeats();
        const next: HeartbeatBeat = {
          ...BEAT,
          owner_token: 'bbbb2222-boot',
          beat_at: T1,
        };
        await expect(port.recordBeat(next)).resolves.toBe('written');
        const rows = await h.storedHeartbeats();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            _id: BEAT._id,
            owner_token: next.owner_token,
            beat_at: T1,
            boot_at: BOOT,
          }),
        );
        expect(rows[0].createdAt).toEqual(first.createdAt);
      });

      it('two first beats at once leave one row, and neither throws', async () => {
        // A local replica set often finishes the first upsert before the
        // second starts, so this does not require a 'duplicate' answer.
        // The adapter unit spec pins that code 11000 is 'duplicate'.
        const settled = await Promise.allSettled([
          h.port().recordBeat({ ...BEAT, _id: 'racer', owner_token: 'a' }),
          h.port().recordBeat({ ...BEAT, _id: 'racer', owner_token: 'b' }),
        ]);
        const results = settled.map((entry) => {
          expect(entry.status).toBe('fulfilled');
          return entry.status === 'fulfilled' ? entry.value : 'written';
        });
        expect(results).toHaveLength(2);
        for (const result of results) {
          expect(['written', 'duplicate']).toContain(result);
        }
        const racers = (await h.storedHeartbeats()).filter(
          (row) => row._id === 'racer',
        );
        expect(racers).toHaveLength(1);
      });

      it('throws when the database fails, and does not answer duplicate', async () => {
        await expectStoreFailure(() => h.brokenPort().recordBeat(BEAT));
      });
    });

    describe('stampFlow', () => {
      it('upserts a missing flow into one row', async () => {
        await h.port().stampFlow('daily_points', OK_STAMP);
        const rows = await h.storedFlows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            _id: 'daily_points',
            last_run_at: T0,
            last_outcome: 'ok',
            last_ok_at: T0,
            last_error: null,
          }),
        );
      });

      it('a later failure keeps last_ok_at and does not add a second row', async () => {
        const port = h.port();
        await port.stampFlow('daily_points', OK_STAMP);
        await port.stampFlow('daily_points', FAILED_STAMP);
        const rows = await h.storedFlows();
        expect(rows).toHaveLength(1);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            _id: 'daily_points',
            last_run_at: T1,
            last_outcome: 'failed',
            last_ok_at: T0,
            last_error: 'mongo timed out',
          }),
        );
      });

      it('a success after a failure clears the reason', async () => {
        const port = h.port();
        await port.stampFlow('purchase_pull', FAILED_STAMP);
        await port.stampFlow('purchase_pull', OK_STAMP);
        const [row] = await h.storedFlows();
        expect(row).toEqual(
          expect.objectContaining({
            _id: 'purchase_pull',
            last_outcome: 'ok',
            last_ok_at: T0,
            last_error: null,
          }),
        );
      });

      it('throws when the database fails, and writes nothing', async () => {
        await expectStoreFailure(() =>
          h.brokenPort().stampFlow('daily_points', OK_STAMP),
        );
        expect(await h.storedFlows()).toEqual([]);
      });
    });

    describe('listHeartbeats', () => {
      it('answers an empty list when no row was ever written', async () => {
        await expect(h.port().listHeartbeats()).resolves.toEqual([]);
      });

      it('returns plain rows in the order they were stored', async () => {
        await h.storeHeartbeat({
          _id: 'b-service',
          owner_token: 'b',
          beat_at: T0,
          boot_at: BOOT,
        });
        await h.storeHeartbeat({
          _id: 'a-service',
          owner_token: 'a',
          beat_at: T1,
          boot_at: BOOT,
        });
        const rows = await h.port().listHeartbeats();
        expectPlainRow(rows);
        expect(rows.map((row) => row._id)).toEqual(['b-service', 'a-service']);
        expect(rows[0]).toEqual(
          expect.objectContaining({
            _id: 'b-service',
            owner_token: 'b',
            beat_at: T0,
            boot_at: BOOT,
          }),
        );
      });

      it('throws when the database fails, and does not answer an empty list', async () => {
        await expectStoreFailure(() => h.brokenPort().listHeartbeats());
      });
    });

    describe('listFlows', () => {
      it('answers an empty list when no row was ever written', async () => {
        await expect(h.port().listFlows()).resolves.toEqual([]);
      });

      it('returns plain rows in the order they were stored', async () => {
        await h.storeFlow({
          _id: 'purchase_pull',
          last_run_at: T1,
          last_outcome: 'failed',
          last_error: 'late',
        });
        await h.storeFlow({
          _id: 'daily_points',
          last_run_at: T0,
          last_outcome: 'ok',
          last_ok_at: T0,
          last_error: null,
        });
        const rows: StoredFlowHealth[] = await h.port().listFlows();
        expectPlainRow(rows);
        expect(rows.map((row) => row._id)).toEqual([
          'purchase_pull',
          'daily_points',
        ]);
        expect(rows[1]).toEqual(
          expect.objectContaining({
            _id: 'daily_points',
            last_outcome: 'ok',
            last_error: null,
          }),
        );
      });

      it('throws when the database fails, and does not answer an empty list', async () => {
        await expectStoreFailure(() => h.brokenPort().listFlows());
      });
    });
  });
}
