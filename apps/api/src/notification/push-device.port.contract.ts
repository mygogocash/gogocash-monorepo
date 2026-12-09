import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';

import type {
  PushDeviceChange,
  PushDevicePort,
  PushDeviceUpsert,
} from './push-device.port';

/**
 * The contract every `PushDevicePort` adapter keeps (#6400 Parts 2, 5, 10 and 13).
 * The MongoDB adapter runs it now; a later adapter runs the same suite. The
 * race cases pin what the old service code did, not what would be better.
 */
export interface PushDeviceContractCapabilities {
  /** PG `0045` does not store `__v`. */
  storesMongooseVersion?: boolean;
  /** PG `0045` requires non-null `platform`, `locale`, and `last_seen_at`. */
  supportsMissingRequiredDeviceColumns?: boolean;
}

export interface PushDeviceContractHarness {
  port(): PushDevicePort;
  reset(): Promise<void>;
  /** Registers a device for the member, outside the port. */
  storeDevice(userId: Types.ObjectId, token: string): Promise<void>;
  /** Stores one row as given (every field is the test's), outside the port. */
  storeRaw(row: Record<string, unknown>): Promise<Types.ObjectId>;
  /** Every stored row, outside the port. */
  stored(): Promise<Array<Record<string, unknown>>>;
  /** A port whose database fails every read and refuses every write. */
  brokenPort(): PushDevicePort;
  capabilities?: PushDeviceContractCapabilities;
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
      if (h.capabilities?.storesMongooseVersion !== false) {
        expect(only.__v).toBe(0);
      }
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

    describe('the dispatcher and reconciler calls (#6400 Part 13)', () => {
      const MARKED = new Date('2026-11-10T00:00:00.000Z');
      const raw = (userId: Types.ObjectId, token: string, extra = {}) =>
        h.storeRaw({
          user_id: userId,
          transport: 'expo',
          token,
          platform: 'ios',
          locale: 'en',
          last_seen_at: AT,
          ...extra,
        });
      const idsOf = (rows: Array<Record<string, unknown>>) =>
        rows.map((r) => String(r._id)).sort();
      const refusedOrNothing = <T>(call: () => Promise<T>) =>
        call().then(
          (value) => value,
          () => 'refused' as const,
        );

      it('listForUser answers every device of the member as plain rows, and nothing of another member', async () => {
        const a = await raw(member, 'mine-1');
        const web = await raw(member, SUBSCRIPTION.endpoint, {
          transport: 'web',
          platform: 'web',
          subscription: SUBSCRIPTION,
          endpoint_refused_at: MARKED,
        });
        const b = await raw(member, 'mine-2', { locale: 'th' });
        await raw(other, 'theirs-1');
        await raw(other, 'theirs-2');
        const rows = await h.port().listForUser(member);
        expect(rows).toHaveLength(3);
        for (const row of rows) expectPlainRow(row);
        expect(idsOf(rows as never)).toEqual([a, web, b].map(String).sort());
        expect(rows.every((r) => String(r.user_id) === String(member))).toBe(
          true,
        );
        const webRow = rows.find((r) => String(r._id) === String(web));
        expect(webRow).toMatchObject({
          transport: 'web',
          token: SUBSCRIPTION.endpoint,
          subscription: SUBSCRIPTION,
          endpoint_refused_at: MARKED,
        });
        const thRow = rows.find((r) => String(r._id) === String(b));
        expect(thRow).toMatchObject({ locale: 'th', last_seen_at: AT });
      });

      it('listForUser keeps only the fields a row holds (no defaults, no subscription on an expo row)', async () => {
        if (h.capabilities?.supportsMissingRequiredDeviceColumns === false) {
          const legacy = await h.storeRaw({
            user_id: member,
            transport: 'expo',
            token: 'legacy',
            platform: 'ios',
            locale: 'en',
            last_seen_at: AT,
          });
          const [row] = await h.port().listForUser(member);
          expect(row._id).toEqual(legacy);
          expect(row).not.toHaveProperty('subscription');
          expect(row).not.toHaveProperty('endpoint_refused_at');
          return;
        }
        const legacy = await h.storeRaw({
          user_id: member,
          transport: 'expo',
          token: 'legacy',
        });
        const [row] = await h.port().listForUser(member);
        expect(row._id).toEqual(legacy);
        expect(row).not.toHaveProperty('subscription');
        expect(row).not.toHaveProperty('locale');
        expect(row).not.toHaveProperty('last_seen_at');
        expect(row).not.toHaveProperty('endpoint_refused_at');
      });

      it('listForUser answers an empty list for a member with no device, even when others have some', async () => {
        await raw(other, 'theirs');
        await expect(h.port().listForUser(member)).resolves.toEqual([]);
      });

      it('deleteById removes exactly that row and answers true, then false', async () => {
        const mine = await raw(member, 'mine-1');
        const sameMember = await raw(member, 'mine-2');
        const theirs = await raw(other, 'theirs-1');
        await expect(h.port().deleteById(mine)).resolves.toBe(true);
        expect(idsOf(await h.stored())).toEqual(
          [sameMember, theirs].map(String).sort(),
        );
        await expect(h.port().deleteById(mine)).resolves.toBe(false);
        await expect(h.port().deleteById(new Types.ObjectId())).resolves.toBe(
          false,
        );
        expect(await h.stored()).toHaveLength(2);
      });

      it('deleteById removes the row by its id alone, even when another member registered the device since the push (kept as the old code had it)', async () => {
        // The reconciler held the device id from the send; by the time the
        // receipt says "not registered" the same handset may belong to
        // another member. The old `deleteOne({ _id })` deleted it anyway,
        // and this pins that. It is a known weakness, not a wanted rule.
        const first = savedRow(
          await h.port().upsertByToken(TOKEN, change(member)),
        );
        savedRow(await h.port().upsertByToken(TOKEN, change(other)));
        await expect(h.port().deleteById(first._id)).resolves.toBe(true);
        expect(await h.stored()).toEqual([]);
      });

      it('a delete by an id that is missing (undefined or null, which the type forbids) removes nothing', async () => {
        await raw(member, 'mine');
        await raw(other, 'theirs');
        // An adapter may refuse or may match nothing. It must never read a
        // missing id as "every row" or as "the first row".
        for (const missing of [undefined, null]) {
          const outcome = await refusedOrNothing(() =>
            h.port().deleteById(missing as never),
          );
          expect(['refused', false]).toContain(outcome);
        }
        expect(await h.stored()).toHaveLength(2);
      });

      it('deleteByIds removes exactly the rows named and answers how many went', async () => {
        const a = await raw(member, 'a');
        const b = await raw(other, 'b');
        const keep1 = await raw(member, 'keep-1');
        const keep2 = await raw(other, 'keep-2');
        await expect(
          h.port().deleteByIds([a, b, new Types.ObjectId()]),
        ).resolves.toBe(2);
        expect(idsOf(await h.stored())).toEqual(
          [keep1, keep2].map(String).sort(),
        );
        await expect(h.port().deleteByIds([a, b])).resolves.toBe(0);
      });

      it('deleteByIds with an empty list, or a missing one, removes nothing', async () => {
        await raw(member, 'mine');
        await raw(other, 'theirs');
        await expect(h.port().deleteByIds([])).resolves.toBe(0);
        for (const missing of [undefined, null, [undefined], [null]]) {
          const outcome = await refusedOrNothing(() =>
            h.port().deleteByIds(missing as never),
          );
          expect(['refused', 0]).toContain(outcome);
        }
        expect(await h.stored()).toHaveLength(2);
      });

      it('markEndpointRefused marks the named web rows not yet marked, answers how many, and touches nothing else', async () => {
        const unmarked = await raw(member, 'https://web/1', {
          transport: 'web',
          platform: 'web',
        });
        const unmarkedOther = await raw(other, 'https://web/2', {
          transport: 'web',
          platform: 'web',
        });
        const already = await raw(member, 'https://web/3', {
          transport: 'web',
          platform: 'web',
          endpoint_refused_at: MARKED,
        });
        const expo = await raw(member, 'expo-token');
        const notNamed = await raw(member, 'https://web/4', {
          transport: 'web',
          platform: 'web',
        });
        await expect(
          h
            .port()
            .markEndpointRefused(
              [unmarked, unmarkedOther, already, expo, new Types.ObjectId()],
              LATER,
            ),
        ).resolves.toBe(2);
        const by = async (id: Types.ObjectId) =>
          (await h.stored()).find((r) => String(r._id) === String(id))!;
        expect((await by(unmarked)).endpoint_refused_at).toEqual(LATER);
        expect((await by(unmarkedOther)).endpoint_refused_at).toEqual(LATER);
        expect((await by(already)).endpoint_refused_at).toEqual(MARKED);
        expect(await by(expo)).not.toHaveProperty('endpoint_refused_at');
        expect(await by(notNamed)).not.toHaveProperty('endpoint_refused_at');
        expect(await h.stored()).toHaveLength(5);
        // A second call marks nothing: every named web row has its mark.
        await expect(
          h.port().markEndpointRefused([unmarked, unmarkedOther], AT),
        ).resolves.toBe(0);
        expect((await by(unmarked)).endpoint_refused_at).toEqual(LATER);
      });

      it('markEndpointRefused with an empty list, or a missing one, changes nothing', async () => {
        await raw(member, 'https://web/1', { transport: 'web' });
        await expect(h.port().markEndpointRefused([], LATER)).resolves.toBe(0);
        for (const missing of [undefined, null, [undefined], [null]]) {
          const outcome = await refusedOrNothing(() =>
            h.port().markEndpointRefused(missing as never, LATER),
          );
          expect(['refused', 0]).toContain(outcome);
        }
        const [only] = await h.stored();
        expect(only).not.toHaveProperty('endpoint_refused_at');
      });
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
      await expect(broken.listForUser(member)).rejects.toThrow();
      await expect(broken.deleteById(member)).rejects.toThrow();
      await expect(broken.deleteByIds([member])).rejects.toThrow();
      await expect(broken.markEndpointRefused([member], AT)).rejects.toThrow();
    });
  });
}
