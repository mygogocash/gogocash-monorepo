import type { TrackingTapDropCountPort } from './tracking-tap-drop-count.port';

/**
 * The contract every `TrackingTapDropCountPort` adapter keeps (#6398
 * Part 1). The MongoDB adapter runs it now; a Postgres adapter runs the same
 * suite, so the two cannot drift.
 */
export interface TrackingTapDropCountContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): TrackingTapDropCountPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Every stored day, read outside the port. */
  stored(): Promise<Array<{ day: string; count: number; updatedAt: Date }>>;
  /** A port whose database fails every write. */
  brokenPort(): TrackingTapDropCountPort;
}

const T0 = new Date('2026-11-15T05:00:00.000Z');
const T1 = new Date('2026-11-15T06:30:00.000Z');
const CONCURRENT = 20;

export function describeTrackingTapDropCountPortContract(
  name: string,
  harness: () => TrackingTapDropCountContractHarness,
): void {
  describe(`TrackingTapDropCountPort contract: ${name}`, () => {
    let h: TrackingTapDropCountContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('starts a day from nothing: the first call stores its count and stamp', async () => {
      await h.port().addToDay('2026-11-15', 25, T0);
      expect(await h.stored()).toEqual([
        { day: '2026-11-15', count: 25, updatedAt: T0 },
      ]);
    });

    it('adds to the day and moves the stamp on a later call', async () => {
      const port = h.port();
      await port.addToDay('2026-11-15', 25, T0);
      await port.addToDay('2026-11-15', 3, T1);
      expect(await h.stored()).toEqual([
        { day: '2026-11-15', count: 28, updatedAt: T1 },
      ]);
    });

    it('keeps each day apart', async () => {
      const port = h.port();
      await port.addToDay('2026-11-15', 25, T0);
      await port.addToDay('2026-11-16', 2, T1);
      const rows = await h.stored();
      expect(rows).toHaveLength(2);
      expect(rows).toContainEqual({
        day: '2026-11-15',
        count: 25,
        updatedAt: T0,
      });
      expect(rows).toContainEqual({
        day: '2026-11-16',
        count: 2,
        updatedAt: T1,
      });
    });

    it(`counts ${CONCURRENT} concurrent first writes of one day as ${CONCURRENT}, in one document`, async () => {
      const port = h.port();
      await Promise.all(
        Array.from({ length: CONCURRENT }, () =>
          port.addToDay('2026-11-15', 1, T0),
        ),
      );
      expect(await h.stored()).toEqual([
        { day: '2026-11-15', count: CONCURRENT, updatedAt: T0 },
      ]);
    });

    it('throws when the store fails', async () => {
      await expect(
        h.brokenPort().addToDay('2026-11-15', 1, T0),
      ).rejects.toBeDefined();
    });
  });
}
