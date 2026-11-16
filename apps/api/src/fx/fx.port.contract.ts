import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type { FxPort, FxSnapshotWrite, StoredFxSnapshot } from './fx.port';

/**
 * The contract every `FxPort` adapter keeps (#6396 Part 1). The MongoDB
 * adapter runs it now; a Postgres adapter runs the same suite.
 *
 * Snapshot and health ids are business keys (`USD`, `fallback-fx-refused:VND`),
 * so the stored rows keep `_id`. `__v` is store-only and is omitted.
 */
export interface FxContractHarness {
  port(): FxPort;
  reset(): Promise<void>;
  storedSnapshots(): Promise<Array<Record<string, unknown>>>;
  storedHealth(): Promise<Array<Record<string, unknown>>>;
  brokenPort(): FxPort;
}

const HOUR = 60 * 60 * 1000;
const GAP = 6 * HOUR;
const T0 = new Date('2026-11-15T05:00:00.000Z');
const T1 = new Date(T0.getTime() + HOUR);
// Exactly six hours after the start: the last failure is not *before* the
// quiet line, so the count is kept.
const T_GAP = new Date(T0.getTime() + GAP);
// More than six hours after that last failure, so the count starts again.
const T_RESTART = new Date(T_GAP.getTime() + GAP + 1);

function write(overrides: Partial<FxSnapshotWrite> = {}): FxSnapshotWrite {
  return {
    rates: { THB: 2, USD: 0.25, BAD: 1 },
    fetched_at: T0,
    source: 'src-a',
    bot_day: null,
    ...overrides,
  };
}

function healthOf(
  rows: Array<Record<string, unknown>>,
  id: string,
): Record<string, unknown> | undefined {
  return rows.find((row) => row._id === id);
}

function pairsOf(
  row:
    | { refused_pairs?: readonly string[] }
    | Record<string, unknown>
    | null
    | undefined,
): string[] {
  if (!row) return [];
  const pairs = (row as { refused_pairs?: unknown }).refused_pairs;
  if (!Array.isArray(pairs)) return [];
  return pairs
    .filter((pair): pair is string => typeof pair === 'string')
    .sort();
}

export function describeFxPortContract(
  name: string,
  harness: () => FxContractHarness,
): void {
  describe(`FxPort contract: ${name}`, () => {
    let h: FxContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('finds no snapshot for a base that was never stored', async () => {
      await expect(h.port().findSnapshot('USD')).resolves.toBeNull();
    });

    it('stores a snapshot and reads it back as a plain row, free-form rates included', async () => {
      const port = h.port();
      const saved = write();
      await expect(port.upsertSnapshotIfOlder('usd', saved)).resolves.toBe(
        'stored',
      );
      const found = await port.findSnapshot('usd');
      expectPlainRow(found);
      expect(found).toEqual({
        _id: 'usd',
        rates: { THB: 2, USD: 0.25, BAD: 1 },
        fetched_at: T0,
        source: 'src-a',
        bot_day: null,
      });
      expect(Object.getPrototypeOf(found?.rates)).toBe(Object.prototype);
      expect(found?.fetched_at).toBeInstanceOf(Date);
      expect(await h.storedSnapshots()).toEqual([
        {
          _id: 'usd',
          rates: saved.rates,
          fetched_at: T0,
          source: 'src-a',
          bot_day: null,
        },
      ]);
    });

    it('refuses an older table and a table fetched at the same instant', async () => {
      const port = h.port();
      await port.upsertSnapshotIfOlder('USD', write());
      await expect(
        port.upsertSnapshotIfOlder(
          'USD',
          write({
            fetched_at: new Date(T0.getTime() - HOUR),
            rates: { USD: 9 },
          }),
        ),
      ).resolves.toBe('duplicate');
      await expect(
        port.upsertSnapshotIfOlder('USD', write({ rates: { USD: 9 } })),
      ).resolves.toBe('duplicate');
      const found = await port.findSnapshot('USD');
      expect(found?.rates).toEqual({ THB: 2, USD: 0.25, BAD: 1 });
      expect(found?.fetched_at).toEqual(T0);
    });

    it('replaces a snapshot with a newer table, one row per base', async () => {
      const port = h.port();
      await port.upsertSnapshotIfOlder('USD', write());
      await port.upsertSnapshotIfOlder(
        'EUR',
        write({ source: 'src-b', bot_day: '2026-11-14' }),
      );
      const newer = write({
        fetched_at: T1,
        source: 'src-c',
        bot_day: '2026-11-14',
        rates: { USD: 0.5 },
      });
      await expect(port.upsertSnapshotIfOlder('USD', newer)).resolves.toBe(
        'stored',
      );
      const found = await port.findSnapshot('USD');
      expectPlainRow(found);
      expect(found).toEqual({
        _id: 'USD',
        rates: { USD: 0.5 },
        fetched_at: T1,
        source: 'src-c',
        bot_day: '2026-11-14',
      } satisfies StoredFxSnapshot);
      expect(await port.findSnapshot('EUR')).toEqual(
        expect.objectContaining({
          _id: 'EUR',
          source: 'src-b',
          bot_day: '2026-11-14',
        }),
      );
    });

    it('opens a health row, keeps the start inside six hours, and restarts after it', async () => {
      const port = h.port();
      const opened = await port.noteHealthFailure('bot', T0);
      expectPlainRow(opened);
      expect(opened).toEqual(
        expect.objectContaining({
          _id: 'bot',
          failing_since: T0,
          last_failed_at: T0,
        }),
      );
      expect(opened?.failing_since).toBeInstanceOf(Date);

      const held = await port.noteHealthFailure('bot', T_GAP);
      expect(held?.failing_since).toEqual(T0);
      expect(held?.last_failed_at).toEqual(T_GAP);

      const restarted = await port.noteHealthFailure('bot', T_RESTART);
      expectPlainRow(restarted);
      expect(restarted?.failing_since).toEqual(T_RESTART);
      expect(restarted?.last_failed_at).toEqual(T_RESTART);
    });

    it('an earlier failure inside the gap pulls the start back and leaves the last failure', async () => {
      const port = h.port();
      await port.noteHealthFailure('bot', T1);
      const pulled = await port.noteHealthFailure('bot', T0);
      expect(pulled?.failing_since).toEqual(T0);
      expect(pulled?.last_failed_at).toEqual(T1);
    });

    it('deletes a health row, and deleting a missing one is success', async () => {
      const port = h.port();
      await port.noteHealthFailure('bot', T0);
      await port.deleteHealth('bot');
      expect(await h.storedHealth()).toEqual([]);
      await expect(port.deleteHealth('bot')).resolves.toBeUndefined();
    });

    it('unions refused pairs inside the gap and replaces them when the count restarts', async () => {
      const port = h.port();
      const id = 'fallback-fx-refused:VND';
      const opened = await port.noteHealthRefusal(
        id,
        ['VND:USD', 'VND:THB'],
        T0,
      );
      expectPlainRow(opened);
      expect(pairsOf(opened)).toEqual(['VND:THB', 'VND:USD']);
      expect(opened?.failing_since).toEqual(T0);

      const united = await port.noteHealthRefusal(id, ['USD:VND'], T_GAP);
      expect(pairsOf(united)).toEqual(['USD:VND', 'VND:THB', 'VND:USD']);
      expect(united?.failing_since).toEqual(T0);

      const replaced = await port.noteHealthRefusal(id, ['VND:EUR'], T_RESTART);
      expectPlainRow(replaced);
      expect(pairsOf(replaced)).toEqual(['VND:EUR']);
      expect(replaced?.failing_since).toEqual(T_RESTART);
    });

    it('removes listed pairs and deletes a row left empty only when its last failure is not after at', async () => {
      const port = h.port();
      const id = 'fallback-fx-refused:SGD';
      await port.noteHealthRefusal(id, ['SGD:USD', 'SGD:THB'], T0);
      await port.noteHealthRefusal(id, ['SGD:USD'], T1);
      await expect(port.removeRefusedPairs([id], ['SGD:EUR'])).resolves.toBe(0);
      expect(pairsOf(healthOf(await h.storedHealth(), id))).toEqual([
        'SGD:THB',
        'SGD:USD',
      ]);

      await expect(
        port.removeRefusedPairs([id], ['SGD:USD', 'SGD:THB']),
      ).resolves.toBe(1);
      expect(pairsOf(healthOf(await h.storedHealth(), id))).toEqual([]);
      await port.deleteClearedRefusals([id], T0);
      expect(healthOf(await h.storedHealth(), id)?.last_failed_at).toEqual(T1);
      await port.deleteClearedRefusals([id], T1);
      expect(healthOf(await h.storedHealth(), id)).toBeUndefined();
    });

    it('keeps a health row that still lists a pair when its last failure is not after at', async () => {
      const port = h.port();
      const id = 'fallback-fx-refused:IDR';
      await port.noteHealthRefusal(id, ['IDR:USD'], T0);
      await port.deleteClearedRefusals([id], T0);
      const kept = healthOf(await h.storedHealth(), id);
      expect(pairsOf(kept)).toEqual(['IDR:USD']);
      expect(kept?.last_failed_at).toEqual(T0);
    });

    it('throws from every method when the database fails, never an empty or duplicate answer', async () => {
      const port = h.brokenPort();
      const saved = write();
      await expect(port.findSnapshot('USD')).rejects.toThrow();
      await expect(port.upsertSnapshotIfOlder('USD', saved)).rejects.toThrow();
      await expect(port.deleteHealth('bot')).rejects.toThrow();
      await expect(port.noteHealthFailure('bot', T0)).rejects.toThrow();
      await expect(
        port.noteHealthRefusal('bot', ['USD:VND'], T0),
      ).rejects.toThrow();
      await expect(
        port.removeRefusedPairs(['bot'], ['USD:VND']),
      ).rejects.toThrow();
      await expect(port.deleteClearedRefusals(['bot'], T0)).rejects.toThrow();
    });
  });
}
