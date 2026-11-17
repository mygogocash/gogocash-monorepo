import { captureEveryLog } from 'src/test-support/capture-every-log';

import type {
  SupportPushSlotClaim,
  SupportWakePushPort,
} from './support-wake-push.port';

/**
 * The contract every `SupportWakePushPort` adapter keeps (#6468 Part 2).
 * The MongoDB adapter runs it now; a later adapter runs the same suite.
 * Data is synthetic. The harness writes threads outside the port, with
 * chosen ids, so each case starts from a stored row it controls.
 */
export interface SupportWakePushContractHarness {
  /** A port over the store the suite empties before each test. */
  port(): SupportWakePushPort;
  /** Empties the store. */
  reset(): Promise<void>;
  /** Writes one thread exactly as given, outside the port. */
  storeThread(row: StoredThreadFixture): Promise<void>;
  /**
   * Every thread, read outside the port, in order of id, with the id as hex
   * and without store-only fields. A field that was never stored is absent
   * from the row, not null.
   */
  storedThreads(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): SupportWakePushPort;
}

type StoredThreadFixture = {
  _id: string;
  channel: string;
  channel_user_id: string;
  status: string;
  /** `undefined` leaves the field out of the stored row, as an old thread has it. */
  last_member_push_at?: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

const TARGET = '64b0000000000000000000c1';
const DECOY = '64b0000000000000000000c2';
const ABSENT = '64b0000000000000000000c9';
const MEMBER = '64b0000000000000000000a1';
const OTHER_MEMBER = '64b0000000000000000000a2';

const WINDOW_MS = 5 * 60 * 1000;
const NOW = new Date('2026-11-15T05:00:00.000Z');
const CUTOFF = new Date(NOW.getTime() - WINDOW_MS);
const LONG_AGO = new Date('2026-11-14T05:00:00.000Z');
const CREATED = new Date('2026-11-13T05:00:00.000Z');

function thread(
  id: string,
  owner: string,
  lastPush: Date | null | undefined,
  overrides: Partial<Pick<StoredThreadFixture, 'channel' | 'status'>> = {},
): StoredThreadFixture {
  return {
    _id: id,
    channel: 'in_app',
    channel_user_id: owner,
    status: 'open',
    last_member_push_at: lastPush,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...overrides,
  };
}

function claim(
  threadId: string,
  at: Date = NOW,
  notAfter: Date = CUTOFF,
): SupportPushSlotClaim {
  return { threadId, at, notAfter };
}

/** The stored row with this id, which must be there. */
function rowOf(
  rows: Array<Record<string, unknown>>,
  id: string,
): Record<string, unknown> {
  const row = rows.find((item) => item._id === id);
  expect(row).toBeDefined();
  return row!;
}

export function describeSupportWakePushPortContract(
  name: string,
  harness: () => SupportWakePushContractHarness,
): void {
  describe(`SupportWakePushPort contract: ${name}`, () => {
    let h: SupportWakePushContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    describe('claimMemberPushSlot', () => {
      it('claims a thread that was never pushed to, stores the time asked for, and leaves another member thread alone', async () => {
        // The decoy is stored first and also has no push, so a write that
        // lost its thread id hits the decoy on every store.
        await h.storeThread(thread(DECOY, OTHER_MEMBER, null));
        await h.storeThread(thread(TARGET, MEMBER, null));
        const before = await h.storedThreads();

        await expect(h.port().claimMemberPushSlot(claim(TARGET))).resolves.toBe(
          true,
        );

        const after = await h.storedThreads();
        expect(rowOf(after, TARGET).last_member_push_at).toEqual(NOW);
        expect(rowOf(after, DECOY)).toEqual(rowOf(before, DECOY));
      });

      it('changes nothing on the claimed thread but its last push and its update time', async () => {
        await h.storeThread(thread(TARGET, MEMBER, null));
        const before = rowOf(await h.storedThreads(), TARGET);

        await h.port().claimMemberPushSlot(claim(TARGET));

        const after = { ...rowOf(await h.storedThreads(), TARGET) };
        delete after.last_member_push_at;
        delete after.updatedAt;
        const expected = { ...before };
        delete expected.last_member_push_at;
        delete expected.updatedAt;
        expect(after).toEqual(expected);
      });

      it('claims whatever the thread status or channel is: only the push slot decides', async () => {
        await h.storeThread(
          thread(TARGET, MEMBER, null, {
            channel: 'line_oa',
            status: 'closed',
          }),
        );
        await expect(h.port().claimMemberPushSlot(claim(TARGET))).resolves.toBe(
          true,
        );
        expect(
          rowOf(await h.storedThreads(), TARGET).last_member_push_at,
        ).toEqual(NOW);
      });

      it('claims a thread whose stored row has no last-push field at all', async () => {
        await h.storeThread(thread(DECOY, OTHER_MEMBER, undefined));
        await h.storeThread(thread(TARGET, MEMBER, undefined));
        expect(rowOf(await h.storedThreads(), TARGET)).not.toHaveProperty(
          'last_member_push_at',
        );

        await expect(h.port().claimMemberPushSlot(claim(TARGET))).resolves.toBe(
          true,
        );

        const after = await h.storedThreads();
        expect(rowOf(after, TARGET).last_member_push_at).toEqual(NOW);
        expect(rowOf(after, DECOY)).not.toHaveProperty('last_member_push_at');
      });

      it('claims a thread whose last push is well before the cutoff', async () => {
        await h.storeThread(thread(TARGET, MEMBER, LONG_AGO));
        await expect(h.port().claimMemberPushSlot(claim(TARGET))).resolves.toBe(
          true,
        );
        expect(
          rowOf(await h.storedThreads(), TARGET).last_member_push_at,
        ).toEqual(NOW);
      });

      it('claims a thread whose last push is exactly at the cutoff', async () => {
        await h.storeThread(thread(TARGET, MEMBER, CUTOFF));
        await expect(h.port().claimMemberPushSlot(claim(TARGET))).resolves.toBe(
          true,
        );
        expect(
          rowOf(await h.storedThreads(), TARGET).last_member_push_at,
        ).toEqual(NOW);
      });

      it('does not claim a thread whose last push is one millisecond after the cutoff, and leaves it as stored', async () => {
        const inside = new Date(CUTOFF.getTime() + 1);
        await h.storeThread(thread(TARGET, MEMBER, inside));
        const before = await h.storedThreads();

        await expect(h.port().claimMemberPushSlot(claim(TARGET))).resolves.toBe(
          false,
        );

        expect(await h.storedThreads()).toEqual(before);
        expect(rowOf(before, TARGET).last_member_push_at).toEqual(inside);
      });

      it('takes the bound it is given as it is: a push after a bound an hour back is recent, whatever the time to store', async () => {
        const stored = new Date(NOW.getTime() - 30 * 60 * 1000);
        await h.storeThread(thread(TARGET, MEMBER, stored));
        const before = await h.storedThreads();
        const anHourBack = new Date(NOW.getTime() - 60 * 60 * 1000);

        await expect(
          h.port().claimMemberPushSlot(claim(TARGET, NOW, anHourBack)),
        ).resolves.toBe(false);

        expect(await h.storedThreads()).toEqual(before);
      });

      it('takes the bound it is given as it is: a push a minute ago is old enough for a bound of now, whatever the time to store', async () => {
        const stored = new Date(NOW.getTime() - 60_000);
        await h.storeThread(thread(TARGET, MEMBER, stored));

        await expect(
          h.port().claimMemberPushSlot(claim(TARGET, NOW, NOW)),
        ).resolves.toBe(true);

        expect(
          rowOf(await h.storedThreads(), TARGET).last_member_push_at,
        ).toEqual(NOW);
      });

      it('does not claim a thread pushed to a minute ago, and leaves it as stored', async () => {
        const recent = new Date(NOW.getTime() - 60_000);
        await h.storeThread(thread(DECOY, OTHER_MEMBER, null));
        await h.storeThread(thread(TARGET, MEMBER, recent));
        const before = await h.storedThreads();

        await expect(h.port().claimMemberPushSlot(claim(TARGET))).resolves.toBe(
          false,
        );

        // The decoy has a free slot and the claim names the other thread.
        expect(await h.storedThreads()).toEqual(before);
      });

      it('answers false for a thread that is not there, and stores nothing', async () => {
        await h.storeThread(thread(DECOY, OTHER_MEMBER, null));
        const before = await h.storedThreads();

        await expect(h.port().claimMemberPushSlot(claim(ABSENT))).resolves.toBe(
          false,
        );

        expect(await h.storedThreads()).toEqual(before);
      });

      it('lets exactly one of several claims at once win, and keeps the time of the winning claim', async () => {
        await h.storeThread(thread(TARGET, MEMBER, null));
        const times = Array.from(
          { length: 20 },
          (_, index) => new Date(NOW.getTime() + index),
        );

        const answers = await Promise.all(
          times.map((at) => h.port().claimMemberPushSlot(claim(TARGET, at))),
        );

        expect(answers.filter((won) => won)).toHaveLength(1);
        const winner = times[answers.indexOf(true)];
        expect(
          rowOf(await h.storedThreads(), TARGET).last_member_push_at,
        ).toEqual(winner);
      });

      it('claims again once the stored push has aged past a later cutoff', async () => {
        await h.storeThread(thread(TARGET, MEMBER, null));
        await expect(h.port().claimMemberPushSlot(claim(TARGET))).resolves.toBe(
          true,
        );
        const later = new Date(NOW.getTime() + WINDOW_MS + 1);
        await expect(
          h
            .port()
            .claimMemberPushSlot(
              claim(TARGET, later, new Date(later.getTime() - WINDOW_MS)),
            ),
        ).resolves.toBe(true);
        expect(
          rowOf(await h.storedThreads(), TARGET).last_member_push_at,
        ).toEqual(later);
      });
    });

    describe('logging', () => {
      it('logs nothing at any level, whether the claim wins, loses, finds no thread, or the database fails', async () => {
        await h.storeThread(thread(TARGET, MEMBER, null));
        await h.storeThread(thread(DECOY, OTHER_MEMBER, NOW));
        const logs = captureEveryLog();
        try {
          await h.port().claimMemberPushSlot(claim(TARGET));
          await h.port().claimMemberPushSlot(claim(DECOY));
          await h.port().claimMemberPushSlot(claim(ABSENT));
          await h
            .brokenPort()
            .claimMemberPushSlot(claim(TARGET))
            .catch(() => undefined);
          expect(logs.calls).toEqual([]);
          expect(logs.writes).toEqual([]);
        } finally {
          logs.restore();
        }
      });
    });

    describe('a database failure', () => {
      it('makes the claim throw, never answer false', async () => {
        await expect(
          h.brokenPort().claimMemberPushSlot(claim(TARGET)),
        ).rejects.toThrow();
      });

      it('throws for an id that is not a thread id, never answers false', async () => {
        await h.storeThread(thread(TARGET, MEMBER, null));
        await expect(
          h.port().claimMemberPushSlot(claim('not-a-thread-id')),
        ).rejects.toThrow();
        expect(
          rowOf(await h.storedThreads(), TARGET).last_member_push_at,
        ).toBeNull();
      });
    });
  });
}
