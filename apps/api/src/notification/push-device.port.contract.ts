import { Types } from 'mongoose';

import { expectPlainRow } from 'src/test-support/mongo-port-contract';
import type { PushDevicePort, PushDeviceRow } from './push-device.port';

/**
 * The contract every `PushDevicePort` adapter keeps (#6557 measurement). The
 * MongoDB adapter runs it now; a Postgres adapter runs the same suite.
 */
export interface PushDeviceContractHarness {
  port(): PushDevicePort;
  reset(): Promise<void>;
  /** A device stored outside the port, these fields over a valid expo device. */
  store(fields?: Partial<PushDeviceRow>): Promise<Types.ObjectId>;
  /** One device by id, read outside the port. */
  read(id: Types.ObjectId): Promise<PushDeviceRow | null>;
  /** How many devices are stored. */
  count(): Promise<number>;
  brokenPort(): PushDevicePort;
}

const T0 = new Date('2026-11-01T10:00:00.000Z');

export function describePushDevicePortContract(
  name: string,
  harness: () => PushDeviceContractHarness,
): void {
  describe(`PushDevicePort contract: ${name}`, () => {
    let h: PushDeviceContractHarness;
    const user = new Types.ObjectId();
    beforeEach(async () => {
      h = harness();
      await h.reset();
    });

    const change = (
      over: Record<string, unknown> = {},
      unset: string[] = [],
    ) => ({
      set: {
        user_id: user,
        transport: 'expo',
        platform: 'ios',
        locale: 'th',
        last_seen_at: T0,
        ...over,
      },
      unset,
    });

    it('finds a member own devices, and none for a member without any', async () => {
      const a = await h.store({ user_id: user, token: 'ExponentPushToken[a]' });
      const b = await h.store({ user_id: user, token: 'ExponentPushToken[b]' });
      await h.store({ token: 'ExponentPushToken[c]' });
      const rows = await h.port().findByUser(user);
      expectPlainRow(rows);
      expect(rows.map((r) => String(r._id)).sort()).toEqual(
        [String(a), String(b)].sort(),
      );
      await expect(h.port().findByUser(new Types.ObjectId())).resolves.toEqual(
        [],
      );
    });

    it('finds one device by id, plain, and null for an id it does not hold', async () => {
      const id = await h.store({ token: 'ExponentPushToken[a]', locale: 'en' });
      const row = await h.port().findById(id);
      expectPlainRow(row);
      expect(row).toEqual(
        expect.objectContaining({
          _id: id,
          token: 'ExponentPushToken[a]',
          locale: 'en',
        }),
      );
      await expect(h.port().findById(new Types.ObjectId())).resolves.toBeNull();
    });

    it('says whether a member holds any device', async () => {
      await expect(h.port().hasAnyFor(user)).resolves.toBe(false);
      await h.store({ user_id: user });
      await expect(h.port().hasAnyFor(user)).resolves.toBe(true);
    });

    it('creates a device on the token, and a second call takes it for the new member and clears what it was told to', async () => {
      const port = h.port();
      const sub = { endpoint: 'https://e', keys: { p256dh: 'p', auth: 'a' } };
      const first = await port.upsertByToken(
        'tok',
        change({ subscription: sub, transport: 'web' }),
      );
      expect(first.outcome).toBe('saved');
      if (first.outcome !== 'saved') return;
      expectPlainRow(first.row);
      expect(first.row).toEqual(
        expect.objectContaining({ token: 'tok', user_id: user, locale: 'th' }),
      );
      const other = new Types.ObjectId();
      const second = await port.upsertByToken(
        'tok',
        change({ user_id: other, transport: 'expo' }, ['subscription']),
      );
      expect(second.outcome).toBe('saved');
      expect(await h.count()).toBe(1);
      const stored = await h.read(first.row._id);
      expect(stored?.user_id).toEqual(other);
      expect(stored?.transport).toBe('expo');
      expect(stored?.subscription).toBeUndefined();
    });

    it('answers duplicate, with nothing changed, when the unique token key refuses a create', async () => {
      // Two upserts that both miss the row and both insert: one loses.
      const port = h.port();
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          port.upsertByToken('race', change({ locale: i % 2 ? 'en' : 'th' })),
        ),
      );
      expect(await h.count()).toBe(1);
      for (const r of results) {
        expect(['saved', 'duplicate']).toContain(r.outcome);
      }
      expect(results.some((r) => r.outcome === 'saved')).toBe(true);
    });

    it('updates the existing row of a token and never creates one', async () => {
      const id = await h.store({ token: 'tok', locale: 'th' });
      const updated = await h
        .port()
        .updateByToken('tok', change({ locale: 'en' }));
      expectPlainRow(updated);
      expect(updated).toEqual(
        expect.objectContaining({ _id: id, locale: 'en' }),
      );
      await expect(
        h.port().updateByToken('none', change()),
      ).resolves.toBeNull();
      expect(await h.count()).toBe(1);
    });

    it('deletes by token and member only, and says whether it deleted', async () => {
      const id = await h.store({ user_id: user, token: 'tok' });
      await expect(
        h.port().deleteByTokenAndUser('tok', new Types.ObjectId()),
      ).resolves.toBe(false);
      expect(await h.read(id)).not.toBeNull();
      await expect(h.port().deleteByTokenAndUser('tok', user)).resolves.toBe(
        true,
      );
      await expect(h.port().deleteByTokenAndUser('tok', user)).resolves.toBe(
        false,
      );
    });

    it('deletes one or many devices by id, and leaves the rest', async () => {
      const a = await h.store({ token: 'a' });
      const b = await h.store({ token: 'b' });
      const c = await h.store({ token: 'c' });
      await h.port().deleteById(a);
      await h.port().deleteById(a);
      await h.port().deleteByIds([b]);
      expect(await h.read(a)).toBeNull();
      expect(await h.read(b)).toBeNull();
      expect(await h.read(c)).not.toBeNull();
    });

    it('stamps the refused time on web devices without a stamp, and counts only those', async () => {
      const web = await h.store({ transport: 'web', token: 'w1' });
      const stamped = await h.store({
        transport: 'web',
        token: 'w2',
        endpoint_refused_at: T0,
      });
      const expo = await h.store({ transport: 'expo', token: 'e1' });
      const at = new Date(T0.getTime() + 5_000);
      await expect(
        h.port().markEndpointsRefused([web, stamped, expo], at),
      ).resolves.toBe(1);
      expect((await h.read(web))?.endpoint_refused_at).toEqual(at);
      expect((await h.read(stamped))?.endpoint_refused_at).toEqual(T0);
      expect((await h.read(expo))?.endpoint_refused_at).toBeUndefined();
    });

    it('throws from every method when the database fails, never an empty answer, false or a duplicate', async () => {
      const port = h.brokenPort();
      const id = new Types.ObjectId();
      await expect(port.findByUser(id)).rejects.toThrow();
      await expect(port.findById(id)).rejects.toThrow();
      await expect(port.hasAnyFor(id)).rejects.toThrow();
      await expect(port.upsertByToken('t', change())).rejects.toThrow();
      await expect(port.updateByToken('t', change())).rejects.toThrow();
      await expect(port.deleteByTokenAndUser('t', id)).rejects.toThrow();
      await expect(port.deleteById(id)).rejects.toThrow();
      await expect(port.deleteByIds([id])).rejects.toThrow();
      await expect(port.markEndpointsRefused([id], T0)).rejects.toThrow();
    });
  });
}
