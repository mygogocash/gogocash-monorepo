import { ConflictException, Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MongoUserIdentityAdapter } from './user-identity.mongo.adapter';
import { UserIdentityService } from './user-identity.service';

/**
 * The identity service is the single write seam for `user_identities`.
 * These tests fix the contract downstream money-adjacent lookups will
 * depend on once the customer app switches from `User.address` to
 * `findByProviderExternal('minipay', address)`.
 */
describe('UserIdentityService', () => {
  const userId = new Types.ObjectId();
  const otherUserId = new Types.ObjectId();

  function makeService() {
    const store: Array<Record<string, unknown>> = [];
    const model: any = jest.fn().mockImplementation((doc: unknown) => ({
      ...(doc as object),
      save: jest.fn().mockImplementation(async () => {
        store.push({ ...(doc as object) });
        return { ...(doc as object), _id: new Types.ObjectId() };
      }),
    }));
    model.findOne = jest.fn(async (filter: Record<string, unknown>) => {
      const provider = filter.provider;
      const external = filter.external_user_id;
      const released = filter.released;
      const match = store.find(
        (row) =>
          row.provider === provider &&
          row.external_user_id === external &&
          (released === undefined || row.released === released),
      );
      return match ?? null;
    });
    model.find = jest.fn((filter: Record<string, unknown>) => ({
      sort: () => ({
        lean: async () =>
          store.filter(
            (row) =>
              String(row.user_id) === String(filter.user_id) &&
              (filter.released === undefined ||
                row.released === filter.released),
          ),
      }),
    }));
    model.updateOne = jest.fn(
      async (
        filter: Record<string, unknown>,
        update: Record<string, unknown>,
      ) => {
        const idx = store.findIndex(
          (row) =>
            (filter._id ? String(row._id) === String(filter._id) : true) &&
            (filter.provider ? row.provider === filter.provider : true) &&
            (filter.external_user_id
              ? row.external_user_id === filter.external_user_id
              : true) &&
            (filter.released !== undefined
              ? row.released === filter.released
              : true),
        );
        if (idx === -1) return { matchedCount: 0, modifiedCount: 0 };
        const set = update.$set as Record<string, unknown> | undefined;
        if (set) Object.assign(store[idx], set);
        return { matchedCount: 1, modifiedCount: 1 };
      },
    );

    const service = new UserIdentityService(
      new MongoUserIdentityAdapter(model as never),
    );
    return { service, model, store };
  }

  describe('link', () => {
    it('inserts a released:false row with linked_at when the pair is free', async () => {
      const { service, store } = makeService();

      await service.link({
        user_id: userId,
        provider: 'minipay',
        external_user_id: '0xabc',
        verified_by: 'siwe',
      });

      expect(store).toHaveLength(1);
      expect(store[0]).toMatchObject({
        user_id: userId,
        provider: 'minipay',
        external_user_id: '0xabc',
        released: false,
        verified_by: 'siwe',
      });
      expect(store[0].linked_at).toBeInstanceOf(Date);
    });

    it('is idempotent: relinking the same active pair to the SAME user reuses the row', async () => {
      const { service, store } = makeService();

      await service.link({
        user_id: userId,
        provider: 'minipay',
        external_user_id: '0xabc',
      });
      await service.link({
        user_id: userId,
        provider: 'minipay',
        external_user_id: '0xabc',
      });

      expect(store).toHaveLength(1);
    });

    it('refuses to link the same active pair to a DIFFERENT user', async () => {
      const { service } = makeService();
      await service.link({
        user_id: userId,
        provider: 'minipay',
        external_user_id: '0xabc',
      });

      await expect(
        service.link({
          user_id: otherUserId,
          provider: 'minipay',
          external_user_id: '0xabc',
        }),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  describe('link() when the unique index refuses the insert', () => {
    it('throws the same ConflictException, and does not re-attribute for the loser', async () => {
      const identities = {
        findActive: jest.fn().mockResolvedValue(null),
        insertActive: jest.fn().mockResolvedValue('duplicate'),
      };
      const reattributor = { reattributeQuarantined: jest.fn() };
      const service = new UserIdentityService(
        identities as never,
        reattributor as never,
      );

      const attempt = service.link({
        user_id: new Types.ObjectId(),
        provider: 'minipay',
        external_user_id: '0xABC',
      });

      await expect(attempt).rejects.toBeInstanceOf(ConflictException);
      await expect(attempt).rejects.toThrow(
        'This identity is already linked to another GoGoCash member.',
      );
      expect(reattributor.reattributeQuarantined).not.toHaveBeenCalled();
    });
  });

  describe('release', () => {
    it('flips released to true and stamps released_at, freeing the pair for re-grant', async () => {
      const { service, store, model } = makeService();
      await service.link({
        user_id: userId,
        provider: 'minipay',
        external_user_id: '0xabc',
      });

      await service.release({
        user_id: userId,
        provider: 'minipay',
        external_user_id: '0xabc',
      });

      expect(store[0].released).toBe(true);
      expect(store[0].released_at).toBeInstanceOf(Date);
      expect(model.updateOne).toHaveBeenCalled();
    });
  });

  describe('findByProviderExternal', () => {
    it('returns only the ACTIVE row (released: false), ignoring historical releases', async () => {
      const { service, store } = makeService();
      // Seed a historical released row + an active row on the same pair.
      store.push({
        user_id: otherUserId,
        provider: 'minipay',
        external_user_id: '0xabc',
        released: true,
      });
      await service.link({
        user_id: userId,
        provider: 'minipay',
        external_user_id: '0xabc',
      });

      const active = await service.findByProviderExternal('minipay', '0xabc');
      expect(active?.user_id).toBe(userId);
    });

    it('returns null when no active row exists', async () => {
      const { service } = makeService();
      const active = await service.findByProviderExternal('minipay', '0xabc');
      expect(active).toBeNull();
    });
  });

  describe('listForUser', () => {
    it('lists identities for a user, defaulting to active-only', async () => {
      const { service } = makeService();
      await service.link({
        user_id: userId,
        provider: 'minipay',
        external_user_id: '0xabc',
      });
      await service.link({
        user_id: userId,
        provider: 'line',
        external_user_id: 'U-line-1',
      });
      // Another user's identity — must not leak into this listing.
      await service.link({
        user_id: otherUserId,
        provider: 'minipay',
        external_user_id: '0xdef',
      });

      const rows = await service.listForUser(userId);
      expect(rows).toHaveLength(2);
      expect(rows.map((r) => r.provider).sort()).toEqual(['line', 'minipay']);
    });
  });

  describe('dualWriteFromUserColumns', () => {
    it('mints identities from address/id_line/id_telegram/id_google/id_facebook without dropping the columns', async () => {
      const { service, store } = makeService();

      await service.dualWriteFromUserColumns({
        _id: userId,
        address: '0xABC',
        id_line: 'U-line-1',
        id_telegram: 'tg-1',
        id_google: 'goog-1',
        id_facebook: 'fb-1',
      });

      const providers = store.map((row) => row.provider).sort();
      expect(providers).toEqual([
        'facebook',
        'google',
        'line',
        'minipay',
        'telegram',
      ]);
      // Wallet addresses are lowercased at the write seam.
      const minipay = store.find((row) => row.provider === 'minipay');
      expect(minipay?.external_user_id).toBe('0xabc');
    });

    it('skips empty / undefined columns silently', async () => {
      const { service, store } = makeService();

      await service.dualWriteFromUserColumns({
        _id: userId,
        address: '',
        id_line: undefined,
        id_telegram: '   ',
      });

      expect(store).toHaveLength(0);
    });

    // #5862 P-L3: a skipped column's warning names the member by `userRef`,
    // the last 6 characters of the id, never the full id.
    it('given a column another member owns > then the warning carries userRef and never the full member id', async () => {
      const { service, store } = makeService();
      store.push({
        user_id: otherUserId,
        provider: 'line',
        external_user_id: 'U-line-1',
        released: false,
      });
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        await service.dualWriteFromUserColumns({
          _id: userId,
          id_line: 'U-line-1',
        });
        const lines = warn.mock.calls.map((call) => String(call[0]));
        expect(lines).toEqual([
          expect.stringContaining(
            `userRef=${userId.toHexString().slice(-6)} provider=line`,
          ),
        ]);
        expect(lines.join('\n')).not.toContain(userId.toHexString());
      } finally {
        warn.mockRestore();
      }
    });

    it('given a partner re-attribution that throws > then the warning carries userRef and never the full member id', async () => {
      const { model } = makeService();
      const reattributor = {
        reattributeQuarantined: jest.fn(async () => {
          throw new Error('partner scan failed');
        }),
      };
      const service = new UserIdentityService(
        new MongoUserIdentityAdapter(model as never),
        reattributor as never,
      );
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      try {
        await service.link({
          user_id: userId,
          provider: 'line',
          external_user_id: 'U-line-2',
        });
        const lines = warn.mock.calls.map((call) => String(call[0]));
        expect(lines).toEqual([
          expect.stringContaining(
            `Partner re-attribution failed for userRef=${userId.toHexString().slice(-6)}`,
          ),
        ]);
        expect(lines.join('\n')).not.toContain(userId.toHexString());
      } finally {
        warn.mockRestore();
      }
    });

    it('is safe to re-run: a second pass does not duplicate rows for the same user', async () => {
      const { service, store } = makeService();
      const user = { _id: userId, address: '0xABC', id_line: 'U-line-1' };

      await service.dualWriteFromUserColumns(user);
      await service.dualWriteFromUserColumns(user);

      expect(store).toHaveLength(2);
    });
  });
});
