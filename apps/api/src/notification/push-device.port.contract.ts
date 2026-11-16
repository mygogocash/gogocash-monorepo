import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  PushDeviceChange,
  PushDevicePort,
  PushDeviceUpsert,
} from './push-device.port';

/**
 * The contract every `PushDevicePort` adapter keeps (#6400 Parts 2, 5 and 10).
 * The MongoDB adapter runs it now; a later adapter runs the same suite. The
 * race cases pin what the old service code did, not what would be better.
 */
export interface PushDeviceContractHarness {
  port(): PushDevicePort;
  reset(): Promise<void>;
  /** Registers a device for the member, outside the port. */
  storeDevice(userId: Types.ObjectId, token: string): Promise<void>;
  /** Every stored row, outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): PushDevicePort;
}

const AT = new Date('2026-11-15T05:00:00.000Z');
const LATER = new Date('2026-11-16T05:00:00.000Z');
const TOKEN = 'ExponentPushToken[contract-device]';
const SUBSCRIPTION = {
  endpoint: 'https://fcm.googleapis.com/fcm/send/contract',
  expirationTime: null,
  keys: { p256dh: 'contract-p256dh', auth: 'contract-auth' },
};

const change = (
  userId: Types.ObjectId,
  overrides: Partial<PushDeviceChange['set']> = {},
  clearSubscription = true,
): PushDeviceChange => ({
  set: {
    user_id: userId,
    transport: 'expo',
    platform: 'ios',
    locale: 'en',
    last_seen_at: AT,
    ...overrides,
  },
  clearSubscription,
});

const savedRow = (result: PushDeviceUpsert) => {
  if (result.outcome !== 'saved') {
    throw new Error(`expected a saved row, got ${result.outcome}`);
  }
  return result.row;
};

export function describePushDevicePortContract(
  name: string,
  harness: () => PushDeviceContractHarness,
): void {
  describe(`PushDevicePort contract: ${name}`, () => {
    let h: PushDeviceContractHarness;
    let member: Types.ObjectId;
    let other: Types.ObjectId;
    beforeEach(async () => {
      h = harness();
      await h.reset();
      member = new Types.ObjectId();
      other = new Types.ObjectId();
    });

    it('hasAnyFor is false for a member with no device, even when another member has one', async () => {
      await h.storeDevice(new Types.ObjectId(), 'token-of-someone-else');
      await expect(h.port().hasAnyFor(member)).resolves.toBe(false);
    });

    it('hasAnyFor is true, as a boolean, for a member with one device or several', async () => {
      await h.storeDevice(member, 'token-1');
      await expect(h.port().hasAnyFor(member)).resolves.toBe(true);
      await h.storeDevice(member, 'token-2');
      await expect(h.port().hasAnyFor(member)).resolves.toBe(true);
    });

    it('upsertByToken creates the row with the schema defaults, as a plain row', async () => {
      const result = await h.port().upsertByToken(TOKEN, change(member));
      const row = savedRow(result);
      expectPlainRow(row);
      expect(row).toMatchObject({
        user_id: member,
        transport: 'expo',
        token: TOKEN,
        platform: 'ios',
        locale: 'en',
        last_seen_at: AT,
      });
      expect(row._id).toBeInstanceOf(Types.ObjectId);
      expect(row.createdAt).toBeInstanceOf(Date);
      expect(row.updatedAt).toBeInstanceOf(Date);
      expect(row).not.toHaveProperty('subscription');
      const [only, ...rest] = await h.stored();
      expect(rest).toEqual([]);
      expect(only._id).toEqual(row._id);
      expect(only.__v).toBe(0);
    });

    it('upsertByToken twice for one token updates the same row', async () => {
      const first = savedRow(
        await h.port().upsertByToken(TOKEN, change(member)),
      );
      const second = savedRow(
        await h.port().upsertByToken(
          TOKEN,
          change(member, {
            locale: 'th',
            platform: 'android',
            last_seen_at: LATER,
          }),
        ),
      );
      expect(second._id).toEqual(first._id);
      expect(second).toMatchObject({
        locale: 'th',
        platform: 'android',
        last_seen_at: LATER,
      });
      expect(second.createdAt).toEqual(first.createdAt);
      expect(await h.stored()).toHaveLength(1);
    });

    it('upsertByToken for a token another member holds reassigns the row, filtering on the token alone', async () => {
      const first = savedRow(
        await h.port().upsertByToken(TOKEN, change(member)),
      );
      const second = savedRow(
        await h.port().upsertByToken(TOKEN, change(other)),
      );
      expect(second._id).toEqual(first._id);
      expect(second.user_id).toEqual(other);
      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(rows[0].user_id).toEqual(other);
      await expect(h.port().hasAnyFor(member)).resolves.toBe(false);
      await expect(h.port().hasAnyFor(other)).resolves.toBe(true);
    });

    it('upsertByToken keeps a web subscription verbatim, and clears it when asked', async () => {
      const web = savedRow(
        await h
          .port()
          .upsertByToken(
            SUBSCRIPTION.endpoint,
            change(
              member,
              { transport: 'web', subscription: SUBSCRIPTION },
              false,
            ),
          ),
      );
      expect(web.subscription).toEqual(SUBSCRIPTION);
      // Neither set nor cleared: the stored subscription stays.
      const kept = savedRow(
        await h
          .port()
          .upsertByToken(SUBSCRIPTION.endpoint, change(member, {}, false)),
      );
      expect(kept.subscription).toEqual(SUBSCRIPTION);
      const cleared = savedRow(
        await h
          .port()
          .upsertByToken(SUBSCRIPTION.endpoint, change(member, {}, true)),
      );
      expect(cleared).not.toHaveProperty('subscription');
      expect(await h.stored()).toHaveLength(1);
    });

    it('two members registering one token at the same moment end with one row and no throw, both calls answering that row', async () => {
      // Measured on the old code, 150 pairs, with the unique token index: one
      // row every time, both calls fulfilled with the same id, no retry (the
      // server retries the losing upsert itself), and the owner is whichever
      // write landed last. Pinned as it was, not improved.
      for (let round = 0; round < 10; round += 1) {
        await h.reset();
        const results = await Promise.all([
          h.port().upsertByToken(TOKEN, change(member)),
          h.port().upsertByToken(TOKEN, change(other)),
        ]);
        const [first, second] = results.map(savedRow);
        expect(second._id).toEqual(first._id);
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        expect(rows[0]._id).toEqual(first._id);
        expect([member, other].map(String)).toContain(String(rows[0].user_id));
      }
    });

    it('one member registering one token twice at the same moment ends with one row and no throw, both calls answering that row', async () => {
      for (let round = 0; round < 10; round += 1) {
        await h.reset();
        const results = await Promise.all([
          h.port().upsertByToken(TOKEN, change(member)),
          h.port().upsertByToken(TOKEN, change(member, { locale: 'th' })),
        ]);
        const [first, second] = results.map(savedRow);
        expect(second._id).toEqual(first._id);
        const rows = await h.stored();
        expect(rows).toHaveLength(1);
        expect(rows[0]._id).toEqual(first._id);
        expect(rows[0].user_id).toEqual(member);
        expect(['en', 'th']).toContain(rows[0].locale);
      }
    });

    it('updateByToken updates the row of the token, whoever holds it, and returns it', async () => {
      const first = savedRow(
        await h.port().upsertByToken(TOKEN, change(member)),
      );
      const updated = await h
        .port()
        .updateByToken(
          TOKEN,
          change(other, { locale: 'vi', last_seen_at: LATER }),
        );
      expectPlainRow(updated);
      expect(updated).toMatchObject({
        _id: first._id,
        user_id: other,
        locale: 'vi',
        last_seen_at: LATER,
      });
      expect(await h.stored()).toHaveLength(1);
    });

    it('updateByToken answers null for an unknown token and creates nothing', async () => {
      await expect(
        h.port().updateByToken(TOKEN, change(member)),
      ).resolves.toBeNull();
      expect(await h.stored()).toEqual([]);
    });

    it("deleteByTokenAndUser removes only that member's device", async () => {
      await h.storeDevice(member, 'token-mine');
      await h.storeDevice(other, 'token-theirs');
      await expect(
        h.port().deleteByTokenAndUser('token-theirs', member),
      ).resolves.toBe(false);
      expect(await h.stored()).toHaveLength(2);
      await expect(
        h.port().deleteByTokenAndUser('token-mine', member),
      ).resolves.toBe(true);
      const rows = await h.stored();
      expect(rows).toHaveLength(1);
      expect(rows[0].token).toBe('token-theirs');
      await expect(
        h.port().deleteByTokenAndUser('token-mine', member),
      ).resolves.toBe(false);
    });

    it('findById answers the stored device, plain, with only the fields the row holds', async () => {
      await h.storeDevice(member, 'token-by-id');
      await h.storeDevice(other, 'token-other');
      const stored = (await h.stored()).find((r) => r.token === 'token-by-id');
      const found = await h.port().findById(stored!._id as Types.ObjectId);
      expectPlainRow(found);
      expect(found).toMatchObject({
        _id: stored!._id,
        user_id: member,
        transport: 'expo',
        token: 'token-by-id',
        locale: 'en',
      });
      expect(found).not.toHaveProperty('subscription');
    });

    it('findById keeps a web subscription object as stored', async () => {
      const saved = savedRow(
        await h
          .port()
          .upsertByToken(
            TOKEN,
            change(
              member,
              { transport: 'web', subscription: SUBSCRIPTION },
              false,
            ),
          ),
      );
      const found = await h.port().findById(saved._id);
      expect(found).toMatchObject({
        transport: 'web',
        subscription: SUBSCRIPTION,
      });
    });

    it('findById answers null for an unknown id and for a deleted device, and creates nothing', async () => {
      await expect(h.port().findById(new Types.ObjectId())).resolves.toBeNull();
      const saved = savedRow(
        await h.port().upsertByToken(TOKEN, change(member)),
      );
      await h.port().deleteByTokenAndUser(TOKEN, member);
      await expect(h.port().findById(saved._id)).resolves.toBeNull();
      expect(await h.stored()).toEqual([]);
    });

    it('every method throws when the database fails, never a quiet answer', async () => {
      const broken = h.brokenPort();
      await expect(broken.hasAnyFor(member)).rejects.toThrow();
      await expect(broken.findById(member)).rejects.toThrow();
      await expect(
        broken.upsertByToken(TOKEN, change(member)),
      ).rejects.toThrow();
      await expect(
        broken.updateByToken(TOKEN, change(member)),
      ).rejects.toThrow();
      await expect(
        broken.deleteByTokenAndUser(TOKEN, member),
      ).rejects.toThrow();
    });
  });
}
