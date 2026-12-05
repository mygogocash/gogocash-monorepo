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
    const adapter = new MongoConversionLifecycleAdapter({
      findOneAndUpdate,
    } as never);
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
