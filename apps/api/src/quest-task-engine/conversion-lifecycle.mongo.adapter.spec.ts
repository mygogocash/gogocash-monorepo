import { mongoTokenFor } from 'src/data-access/transaction.mongo.adapter';

import { MongoConversionLifecycleAdapter } from './conversion-lifecycle.mongo.adapter';

/**
 * #6403 Part 9b follow-up (#7387, advisory finding M5 / binding L5): the
 * adapter refuses a first write whose answer does not say whether the upsert
 * inserted. Real MongoDB and the fake stand-in always answer with a boolean,
 * so the shared port contract never reaches that branch; a stand-in model
 * that answers a chosen value does.
 */
describe('MongoConversionLifecycleAdapter.insertLegacyConversionIfAbsent', () => {
  const key = { order_id: 'order-1', merchant_id: 'merchant-1' };
  const fields = { conversion_status: 'pending', payout: 40 };

  function adapterAnswering(answer: unknown) {
    const findOneAndUpdate = jest.fn().mockResolvedValue(answer);
    const adapter = new MongoConversionLifecycleAdapter(
      { findOneAndUpdate } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { adapter, findOneAndUpdate };
  }

  it.each([
    ['updatedExisting missing', { lastErrorObject: {} }],
    ['lastErrorObject missing', {}],
    ['a null answer', null],
    [
      'updatedExisting the text "false"',
      { lastErrorObject: { updatedExisting: 'false' } },
    ],
    [
      'updatedExisting the number 0',
      { lastErrorObject: { updatedExisting: 0 } },
    ],
  ])('refuses the write when the answer has %s', async (_name, answer) => {
    const { adapter } = adapterAnswering(answer);

    await expect(
      adapter.insertLegacyConversionIfAbsent(key, fields),
    ).rejects.toThrow('Conversion first write could not be verified.');
  });

  it('answers true when the upsert inserted the row', async () => {
    const { adapter } = adapterAnswering({
      lastErrorObject: { updatedExisting: false },
    });

    await expect(
      adapter.insertLegacyConversionIfAbsent(key, fields),
    ).resolves.toBe(true);
  });

  it('answers false when the row was already there', async () => {
    const { adapter } = adapterAnswering({
      lastErrorObject: { updatedExisting: true },
    });

    await expect(
      adapter.insertLegacyConversionIfAbsent(key, fields),
    ).resolves.toBe(false);
  });

  it('sends the key as the filter and an upsert that only sets on insert', async () => {
    const { adapter, findOneAndUpdate } = adapterAnswering({
      lastErrorObject: { updatedExisting: false },
    });

    await adapter.insertLegacyConversionIfAbsent(key, fields);

    expect(findOneAndUpdate).toHaveBeenCalledTimes(1);
    const [filter, update, options] = findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual(key);
    expect(Object.keys(update)).toEqual(['$setOnInsert']);
    const { createdAt, updatedAt, ...written } = update.$setOnInsert;
    expect(written).toEqual(fields);
    expect(createdAt).toBeInstanceOf(Date);
    expect(updatedAt).toBeInstanceOf(Date);
    expect(updatedAt).toBe(createdAt);
    expect(options).toEqual({
      upsert: true,
      includeResultMetadata: true,
      timestamps: false,
    });
  });
});

/**
 * #6403 Part 9b, remainder: the merchant-order claim's duplicate branch.
 * Outside a run, a rival's claim that won the `_id` race between the two
 * upserts is not an error: the stored owner is read back. Inside a run the
 * error escapes, so the driver's transaction retry sees it. Real MongoDB
 * never loses that race on cue, so a stand-in collection refuses on demand.
 */
describe('MongoConversionLifecycleAdapter.claimMerchantOrder on a duplicate', () => {
  const row = {
    _id: 'claim-1',
    canonical_identity: 'involve\u0000default\u00001',
    merchant_id: 20,
    source: 'involve',
    provider_account: 'default',
    provider_conversion_id: '1',
    created_at: new Date('2026-01-01T00:00:00.000Z'),
  };
  const owner = { ...row, canonical_identity: 'involve\u0000default\u00002' };

  function adapterRefusing(error: unknown) {
    const updateOne = jest.fn().mockRejectedValue(error);
    const findOne = jest.fn().mockResolvedValue(owner);
    const collection = jest.fn().mockReturnValue({ updateOne, findOne });
    const adapter = new MongoConversionLifecycleAdapter(
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { collection } as never,
    );
    return { adapter, updateOne, findOne, collection };
  }

  it('answers the stored owner when the claim outside a run loses the race', async () => {
    const { adapter, findOne, collection } = adapterRefusing(
      Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
    );

    await expect(adapter.claimMerchantOrder(row, null)).resolves.toBe(owner);
    expect(collection).toHaveBeenCalledWith('conversion_merchant_order_claims');
    expect(findOne).toHaveBeenCalledWith({ _id: 'claim-1' }, undefined);
  });

  it('lets any other refusal outside a run escape, without a read', async () => {
    const refusal = Object.assign(new Error('not primary'), { code: 10107 });
    const { adapter, findOne } = adapterRefusing(refusal);

    await expect(adapter.claimMerchantOrder(row, null)).rejects.toBe(refusal);
    expect(findOne).not.toHaveBeenCalled();
  });

  it('lets the duplicate escape inside a run, so the transaction retries', async () => {
    const duplicate = Object.assign(new Error('E11000 duplicate key'), {
      code: 11000,
    });
    const { adapter, findOne } = adapterRefusing(duplicate);
    const session = { transaction: { isActive: true } };

    await expect(
      adapter.claimMerchantOrder(row, mongoTokenFor(session as never)),
    ).rejects.toBe(duplicate);
    expect(findOne).not.toHaveBeenCalled();
  });
});

describe('MongoConversionLifecycleAdapter.upsertFirstLegacyConversion (#6501)', () => {
  const providerKey = {
    source: 'optimise',
    provider_account: 'default',
    provider_conversion_id: 'opt-99',
  };
  const immutable = {
    ...providerKey,
    user_id: 'user-1',
    offer_id: 42,
  };
  const mutable = {
    conversion_status: 'pending',
    payout: 12,
  };

  function adapterRecordingCalls() {
    const findOneAndUpdate = jest.fn().mockResolvedValue({});
    const adapter = new MongoConversionLifecycleAdapter(
      { findOneAndUpdate } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
    return { adapter, findOneAndUpdate };
  }

  it('does not duplicate key fields into $and on upsertFirstLegacyConversion', async () => {
    const { adapter, findOneAndUpdate } = adapterRecordingCalls();

    await adapter.upsertFirstLegacyConversion(providerKey, immutable, mutable);

    const [filter, update, options] = findOneAndUpdate.mock.calls[0];
    expect(filter).toEqual({
      ...providerKey,
      $and: [{ user_id: 'user-1' }, { offer_id: 42 }],
    });
    expect(update).toEqual({
      $set: mutable,
      $setOnInsert: immutable,
    });
    expect(options).toEqual({ upsert: true, returnDocument: 'after' });
  });

  it('omits $and when immutable has only the key fields and keeps non-key fields on retry', async () => {
    const { adapter, findOneAndUpdate } = adapterRecordingCalls();

    await adapter.upsertFirstLegacyConversion(
      providerKey,
      providerKey,
      mutable,
    );
    await adapter.retryFirstLegacyConversion(providerKey, immutable, mutable);

    expect(findOneAndUpdate.mock.calls[0][0]).toEqual(providerKey);
    expect(findOneAndUpdate.mock.calls[1][0]).toEqual({
      ...providerKey,
      $and: [{ user_id: 'user-1' }, { offer_id: 42 }],
    });
  });
});
