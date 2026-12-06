import 'reflect-metadata';
import { MODULE_METADATA } from '@nestjs/common/constants';

import { WithdrawModule } from './withdraw.module';
import { PayoutShadowHistogramModule } from './payout-shadow-histogram.module';
import { MongoPayoutShadowHistogramStore } from './mongo-payout-shadow-histogram.store';
import { MongoPayoutShadowHistogramAdapter } from './payout-shadow-histogram.mongo.adapter';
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
    const store = new MongoPayoutShadowHistogramStore(
      new MongoPayoutShadowHistogramAdapter(connection as never),
    );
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
});
