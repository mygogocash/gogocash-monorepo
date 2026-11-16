import { WriteFenceLostError, type HeldSchedulerLock } from './scheduler-fence';
import type {
  SchedulerLockPort,
  SchedulerLockSnapshot,
  SchedulerLockWrite,
} from './scheduler-lock.port';

/**
 * The contract every `SchedulerLockPort` adapter keeps (#6396 Part 4).
 * The MongoDB adapter runs it now. It names no MongoDB error class.
 *
 * `assertInSession` (the `$inc` inside the caller's transaction) is not
 * here: it needs a session. `scheduler-fence.mongo.spec.ts` already proves
 * that write, including "nothing committed" after a refused fence.
 */
export interface SchedulerLockContractHarness {
  port(): SchedulerLockPort;
  reset(): Promise<void>;
  /** The lock row, including `_id`, or null when it is absent. */
  stored(lockKey: string): Promise<Record<string, unknown> | null>;
  /** Expire the row on the database clock. Not a port call. */
  expire(lockKey: string): Promise<void>;
  brokenPort(): SchedulerLockPort;
}

const KEY = 'contract-scheduler:v1';
const OWNER_A = 'owner-a';
const OWNER_B = 'owner-b';
const CALL_MS = 5_000;
const TTL_MS = 60_000;

function write(
  ownerToken: string,
  ttlMs: number = TTL_MS,
  lockKey: string = KEY,
): SchedulerLockWrite {
  return { lockKey, ownerToken, ttlMs, callTimeoutMs: CALL_MS };
}

function asHeld(
  snap: SchedulerLockSnapshot,
  ownerToken: string,
): HeldSchedulerLock {
  return {
    lockKey: KEY,
    ownerToken,
    counter: snap.counter,
    incarnation: snap.incarnation ?? '',
    callTimeoutMs: CALL_MS,
  };
}

export function describeSchedulerLockPortContract(
  name: string,
  harness: () => SchedulerLockContractHarness,
): void {
  describe(`SchedulerLockPort contract: ${name}`, () => {
    let h: SchedulerLockContractHarness;
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    it('creates the first record at counter 1, with an incarnation', async () => {
      const created = await h.port().createIfAbsent(write(OWNER_A));
      expect(created).not.toBe('duplicate');
      expect(created).not.toBeNull();
      const snap = created as SchedulerLockSnapshot;
      expect(snap.owner_token).toBe(OWNER_A);
      expect(snap.counter).toBe(1);
      expect(typeof snap.incarnation).toBe('string');
      expect(snap.incarnation).not.toBe('');
      const row = await h.stored(KEY);
      expect(row?._id).toBe(KEY);
      expect(row?.counter).toBe(1);
      expect(row?.owner_token).toBe(OWNER_A);
    });

    it('refuses a second holder while the first holds, and a same owner does not bump the counter', async () => {
      const port = h.port();
      const first = (await port.createIfAbsent(
        write(OWNER_A),
      )) as SchedulerLockSnapshot;
      expect(await port.compareAndTake(write(OWNER_B))).toBeNull();
      expect(await port.recordExists(KEY, CALL_MS)).toBe(true);
      const again = await port.compareAndTake(write(OWNER_A));
      expect(again?.counter).toBe(1);
      expect(again?.incarnation).toBe(first.incarnation);
      expect(await port.renew(write(OWNER_A))).toBe(true);
      expect(await port.renew(write(OWNER_B))).toBe(false);
      expect(await port.compareAndTake(write(OWNER_B))).toBeNull();
    });

    it('after the holder expires, a new owner takes it and the counter rises by one', async () => {
      const port = h.port();
      const first = (await port.createIfAbsent(
        write(OWNER_A),
      )) as SchedulerLockSnapshot;
      await h.expire(KEY);
      const next = await port.compareAndTake(write(OWNER_B));
      expect(next?.owner_token).toBe(OWNER_B);
      expect(next?.counter).toBe(2);
      expect(next?.incarnation).toBe(first.incarnation);
    });

    it('after the TTL a new holder takes it', async () => {
      const port = h.port();
      const first = (await port.createIfAbsent(
        write(OWNER_A, 250),
      )) as SchedulerLockSnapshot;
      expect(first.counter).toBe(1);
      await new Promise((resolve) => setTimeout(resolve, 600));
      const next = await port.compareAndTake(write(OWNER_B));
      expect(next?.owner_token).toBe(OWNER_B);
      expect(next?.counter).toBe(2);
    });

    it('release sets the epoch and the next owner gets the next counter', async () => {
      const port = h.port();
      await port.createIfAbsent(write(OWNER_A));
      expect(
        await port.release({
          lockKey: KEY,
          ownerToken: OWNER_A,
          callTimeoutMs: CALL_MS,
        }),
      ).toBe(true);
      const row = await h.stored(KEY);
      expect(row?.expires_at).toEqual(new Date(0));
      const next = await port.compareAndTake(write(OWNER_B));
      expect(next?.counter).toBe(2);
    });

    it('a stale release matches nothing', async () => {
      const port = h.port();
      await port.createIfAbsent(write(OWNER_A));
      await h.expire(KEY);
      expect(await port.compareAndTake(write(OWNER_B))).toEqual(
        expect.objectContaining({ counter: 2, owner_token: OWNER_B }),
      );
      expect(
        await port.release({
          lockKey: KEY,
          ownerToken: OWNER_A,
          callTimeoutMs: CALL_MS,
        }),
      ).toBe(false);
    });

    it('a second create of the same key is the named duplicate, not a throw', async () => {
      const port = h.port();
      await port.createIfAbsent(write(OWNER_A));
      expect(await port.createIfAbsent(write(OWNER_B))).toBe('duplicate');
      const row = await h.stored(KEY);
      expect(row?.owner_token).toBe(OWNER_A);
      expect(row?.counter).toBe(1);
    });

    it('compareAndTake on an empty collection inserts nothing', async () => {
      expect(await h.port().compareAndTake(write(OWNER_A))).toBeNull();
      expect(await h.port().recordExists(KEY, CALL_MS)).toBe(false);
      expect(await h.stored(KEY)).toBeNull();
    });

    it('assertHeld passes for the counter just taken and refuses a different one', async () => {
      const created = (await h
        .port()
        .createIfAbsent(write(OWNER_A))) as SchedulerLockSnapshot;
      await expect(
        h.port().heldFence(asHeld(created, OWNER_A)).assertHeld(),
      ).resolves.toBeUndefined();
      await expect(
        h
          .port()
          .heldFence(
            asHeld({ ...created, counter: created.counter + 1 }, OWNER_A),
          )
          .assertHeld(),
      ).rejects.toBeInstanceOf(WriteFenceLostError);
    });

    it('a store failure throws, and is not reported as not-taken', async () => {
      const broken = h.brokenPort();
      const held: HeldSchedulerLock = {
        lockKey: KEY,
        ownerToken: OWNER_A,
        counter: 1,
        incarnation: 'none',
        callTimeoutMs: CALL_MS,
      };
      await expect(broken.compareAndTake(write(OWNER_A))).rejects.toThrow();
      await expect(broken.recordExists(KEY, CALL_MS)).rejects.toThrow();
      await expect(broken.createIfAbsent(write(OWNER_A))).rejects.toThrow();
      await expect(broken.renew(write(OWNER_A))).rejects.toThrow();
      await expect(
        broken.release({
          lockKey: KEY,
          ownerToken: OWNER_A,
          callTimeoutMs: CALL_MS,
        }),
      ).rejects.toThrow();
      await expect(broken.heldFence(held).assertHeld()).rejects.toThrow();
    });
  });
}
