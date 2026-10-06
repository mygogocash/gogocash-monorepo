import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';

import { WithdrawModule } from './withdraw.module';
import { PayoutShadowHistogramModule } from './payout-shadow-histogram.module';
import { MongoPayoutShadowHistogramStore } from './mongo-payout-shadow-histogram.store';
import {
  isPersistableShadowHit,
  MemoryPayoutShadowHistogramStore,
  PAYOUT_SHADOW_COLLECTION,
  shadowRejectionKey,
  utcDay,
} from './payout-shadow-histogram.store';

describe('payout shadow histogram store (#2065)', () => {
  it('is registered on WithdrawModule so boot installs the Mongo counter', () => {
    const imports =
      Reflect.getMetadata(MODULE_METADATA.IMPORTS, WithdrawModule) ?? [];
    expect(imports).toEqual(
      expect.arrayContaining([PayoutShadowHistogramModule]),
    );
  });

  it('counts field+reason and never keys on the identifier value', () => {
    const store = new MemoryPayoutShadowHistogramStore();
    const at = new Date('2026-08-25T12:00:00Z');
    store.record(
      {
        dto: 'CreateWithdrawMethod',
        field: 'bank_name',
        reason: 'too_long',
      },
      at,
    );
    store.record(
      {
        dto: 'CreateWithdrawMethod',
        field: 'bank_name',
        reason: 'too_long',
      },
      at,
    );
    const key = shadowRejectionKey(utcDay(at), {
      dto: 'CreateWithdrawMethod',
      field: 'bank_name',
      reason: 'too_long',
    });
    expect(key).toBe('2026-08-25::CreateWithdrawMethod::bank_name::too_long');
    expect(JSON.stringify([...store.counts.keys()])).not.toMatch(
      /Kasikorn|Somchai|\d{8,}/,
    );
    expect(store.histogram()).toEqual([
      { field: 'bank_name', reason: 'too_long', count: 2 },
    ]);
  });

  it('drops hits that are not the allowlisted field/reason/dto', () => {
    const store = new MemoryPayoutShadowHistogramStore();
    expect(
      isPersistableShadowHit({
        dto: 'CreateWithdrawMethod',
        field: 'bank_name',
        reason: 'too_long',
      }),
    ).toBe(true);
    store.record({
      dto: 'CreateWithdrawMethod;db.drop()',
      field: 'bank_name',
      reason: 'too_long',
    } as never);
    store.record({
      dto: 'CreateWithdrawMethod',
      field: 'account_no' as never,
      reason: 'too_long',
    });
    store.record({
      dto: 'NotADto',
      field: 'bank_name',
      reason: 'too_long',
    });
    expect(store.counts.size).toBe(0);
  });

  it('Mongo upsert increments count on the documented collection', async () => {
    const docs = new Map<string, { count: number; dto: string }>();
    const connection = {
      collection: (name: string) => {
        expect(name).toBe(PAYOUT_SHADOW_COLLECTION);
        return {
          updateOne: async (
            { _id }: { _id: string },
            update: {
              $inc: { count: number };
              $setOnInsert: { dto: string };
            },
            options?: { maxTimeMS?: number; upsert?: boolean },
          ) => {
            expect(options?.maxTimeMS).toBe(2_000);
            expect(options?.upsert).toBe(true);
            const existing = docs.get(_id);
            docs.set(_id, {
              count: (existing?.count ?? 0) + update.$inc.count,
              dto: existing?.dto ?? update.$setOnInsert.dto,
            });
          },
          createIndex: async () => 'ok',
        };
      },
    };
    const store = new MongoPayoutShadowHistogramStore(connection as never);
    await store.record({
      dto: 'CreateWithdrawDto',
      field: 'account_number',
      reason: 'account_number_length',
    });
    await store.record({
      dto: 'CreateWithdrawDto',
      field: 'account_number',
      reason: 'account_number_length',
    });
    expect([...docs.values()]).toEqual([
      { count: 2, dto: 'CreateWithdrawDto' },
    ]);
  });

  it('ensureIndexes builds the expiresAt TTL, then the day/field/reason index, on the documented collection', async () => {
    const createIndex = jest.fn(
      async (_key: Record<string, number>, _options?: object) => 'ok',
    );
    const collection = jest.fn((_name: string) => ({ createIndex }));
    const store = new MongoPayoutShadowHistogramStore({ collection } as never);

    await store.ensureIndexes();

    expect(new Set(collection.mock.calls.map(([name]) => name))).toEqual(
      new Set(['withdraw_payout_identifier_rejections']),
    );
    expect(createIndex.mock.calls).toEqual([
      [{ expiresAt: 1 }, { expireAfterSeconds: 0 }],
      [{ day: 1, field: 1, reason: 1 }],
    ]);
  });

  it('ensureIndexes stops at the first failed build and logs only the error name', async () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const createIndex = jest.fn(async () => {
      throw Object.assign(new Error('synthetic detail'), {
        name: 'MongoServerError',
      });
    });
    const store = new MongoPayoutShadowHistogramStore({
      collection: () => ({ createIndex }),
    } as never);

    try {
      await expect(store.ensureIndexes()).resolves.toBeUndefined();
      expect(createIndex).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls).toEqual([
        ['payout-shadow TTL index skipped: MongoServerError'],
      ]);
    } finally {
      warn.mockRestore();
    }
  });
});
