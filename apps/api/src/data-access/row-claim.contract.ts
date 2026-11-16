/**
 * The behaviour every row claim keeps (#6557, "Row claims"). A row claim is a
 * lease held on a queue or domain row, with its fields on the row. The module's
 * port has one intent method that takes a due row (`claimNext`) and one that
 * finishes it with the claim's token. This suite stands in for the planned
 * shared `describeRowClaimContract`: a module's contract calls it with a
 * harness that speaks only the module's own port.
 *
 * Time is the caller's clock (`now` is passed in), as the claims run today.
 */
export interface RowClaimState {
  /** The claim fields say a holder has it. */
  held: boolean;
  token?: string;
  expiresAt?: Date;
  /** The row has been finished (completed or quarantined). */
  finished: boolean;
  attempts: number;
}

export interface RowClaimHarness {
  /** Empties the collection. */
  reset(): Promise<void>;
  /** Adds one due row per entry, due at that time; returns the ids in the same order. */
  seedDue(dueAts: readonly Date[]): Promise<string[]>;
  /** Adds one row some other holder claimed, with this expiry; returns its id. */
  seedHeld(expiresAt: Date): Promise<string>;
  /** Calls the port's claim. The id of the row it answered, or null for "nothing due". */
  claim(token: string, now: Date): Promise<string | null>;
  /** Calls the port's finish with a token (the row ends completed). */
  finish(id: string, token: string): Promise<void>;
  /** The row's claim fields, read outside the port. */
  stateOf(id: string): Promise<RowClaimState>;
}

const T0 = new Date('2026-11-01T10:00:00.000Z');
const LEASE_MS = 60_000;

function at(offsetMs: number): Date {
  return new Date(T0.getTime() + offsetMs);
}

export function describeRowClaimContract(
  name: string,
  harness: () => RowClaimHarness,
  options: { ordered: boolean },
): void {
  describe(`row claim contract: ${name}`, () => {
    let h: RowClaimHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('answers nothing when no row is due', async () => {
      await h.seedDue([at(10_000)]);
      await expect(h.claim('a', T0)).resolves.toBeNull();
    });

    it('marks exactly one row, and leaves the others unclaimed', async () => {
      const ids = await h.seedDue([at(-3_000), at(-2_000), at(-1_000)]);
      const taken = await h.claim('a', T0);
      expect(ids).toContain(taken);
      const states = await Promise.all(ids.map((id) => h.stateOf(id)));
      expect(states.filter((s) => s.held)).toHaveLength(1);
      const mine = await h.stateOf(taken as string);
      expect(mine).toEqual(
        expect.objectContaining({ held: true, token: 'a', finished: false }),
      );
      expect(mine.expiresAt?.getTime()).toBe(T0.getTime() + LEASE_MS);
      expect(mine.attempts).toBe(1);
    });

    it('does not take a held claim again before its expiry', async () => {
      const id = await h.seedHeld(at(30_000));
      await expect(h.claim('a', T0)).resolves.toBeNull();
      await expect(h.claim('a', at(29_999))).resolves.toBeNull();
      expect((await h.stateOf(id)).token).toBe('other');
    });

    it('takes an expired claim, with the new holder as its token', async () => {
      const id = await h.seedHeld(at(-1));
      await expect(h.claim('a', T0)).resolves.toBe(id);
      expect(await h.stateOf(id)).toEqual(
        expect.objectContaining({ held: true, token: 'a' }),
      );
    });

    it('finishes a row for its holder, and the claim fields are gone', async () => {
      const [id] = await h.seedDue([at(-1_000)]);
      await h.claim('a', T0);
      await h.finish(id, 'a');
      expect(await h.stateOf(id)).toEqual(
        expect.objectContaining({
          held: false,
          finished: true,
          token: undefined,
        }),
      );
    });

    it('changes nothing when a stale token finishes a row another holder took', async () => {
      const [id] = await h.seedDue([at(-1_000)]);
      await h.claim('a', T0);
      // The first holder's lease lapses and a second holder takes the row.
      await expect(h.claim('b', at(LEASE_MS + 1))).resolves.toBe(id);
      await h.finish(id, 'a');
      expect(await h.stateOf(id)).toEqual(
        expect.objectContaining({ held: true, token: 'b', finished: false }),
      );
      await h.finish(id, 'b');
      expect((await h.stateOf(id)).finished).toBe(true);
    });

    it('gives N concurrent claimers N different rows, and none answers nothing', async () => {
      const dueAts = Array.from({ length: 8 }, (_, i) => at(-8_000 + i));
      const ids = await h.seedDue(dueAts);
      const taken = await Promise.all(
        ids.map((_, i) => h.claim(`claimer-${i}`, T0)),
      );
      expect(taken.every((id) => id !== null)).toBe(true);
      expect(new Set(taken).size).toBe(8);
      expect([...(taken as string[])].sort()).toEqual([...ids].sort());
    });

    if (options.ordered) {
      it('drains one claimer through the rows in the declared order, oldest due first', async () => {
        const ids = await h.seedDue([at(-1_000), at(-3_000), at(-2_000)]);
        const drained: Array<string | null> = [];
        for (let i = 0; i < 4; i += 1) drained.push(await h.claim('a', T0));
        expect(drained).toEqual([ids[1], ids[2], ids[0], null]);
      });
    }
  });
}
