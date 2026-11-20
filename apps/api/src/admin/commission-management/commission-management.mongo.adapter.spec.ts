import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { fakeCatalogueModels } from '../testing/fake-catalogue-models';
import { MongoCommissionManagementAdapter } from './commission-management.mongo.adapter';

/**
 * #6402 Part 41: the commission management adapter sends the calls the
 * service sent before the move, call for call: the same model method,
 * filter (keys in the same order), sort, limit, a lean read awaited with no
 * `.exec()`, the two writes' `updateOne` with two arguments, and the Manual
 * fee flag's two helper reads on their own models. Nothing else (no
 * `maxTimeMS`, hint or option: the in-memory models have no such method).
 * The recordings hold the wire commands; this pins the calls in CI.
 */
const ID = '640241060000000000000001';
const SWITCH = 'PROGRAM_MANUAL_FEE_ENABLED';
const BEFORE_SELECT =
  '_id brand_id source offer_id fee_mode commission_store commissions product_type upsize_special_commission upsize_product_types countries_iso countries';
const BASE =
  '"disabled":{"$ne":true},"status":{"$ne":"rejected"},"source":{"$in":["involve","optimise"]}';

function adapterOn() {
  const models = fakeCatalogueModels();
  const adapter = new MongoCommissionManagementAdapter(
    models.offers as never,
    models.feeRates as never,
  );
  return { models, adapter };
}

describe('MongoCommissionManagementAdapter call shapes (#6402 Part 41)', () => {
  const saved = process.env[SWITCH];
  afterEach(() => {
    if (saved === undefined) delete process.env[SWITCH];
    else process.env[SWITCH] = saved;
  });

  it.each([
    ['head office, no network', null, 'all', `{${BASE}}`],
    [
      'head office, a named network',
      'accesstrade',
      'all',
      '{"disabled":{"$ne":true},"status":{"$ne":"rejected"},"source":"accesstrade"}',
    ],
    [
      'a country set',
      null,
      ['TH'],
      `{${BASE},"$or":[{"is_global":true},{"countries_iso":{"$in":["TH","INTERNATIONAL","GLOBAL"]}}]}`,
    ],
    ['a set with no country', null, [], `{${BASE},"_id":{"$in":[]}}`],
  ] as const)(
    'the brand list for %s: the filter keys in order, sorted by shown name then name, 200 rows, lean',
    async (_name, source, countrySet, filter) => {
      const { models, adapter } = adapterOn();
      await adapter.findBrandRows(source, countrySet as never);
      expect(models.calls).toHaveLength(1);
      const [call] = models.calls;
      expect(call).toMatchObject({ model: 'Offer', method: 'find' });
      expect(JSON.stringify(call.filter)).toBe(filter);
      expect(JSON.stringify(call.sort)).toBe(
        '{"offer_name_display":1,"offer_name":1}',
      );
      expect(call.limit).toBe(200);
      expect(call.select).toBeUndefined();
      expect(call.chain).toEqual(['sort', 'limit', 'lean', 'then']);
    },
  );

  it('reads the programme by an ObjectId of the id, lean, awaited', async () => {
    const { models, adapter } = adapterOn();
    await adapter.findProgramme(ID.toUpperCase());
    const [call] = models.calls;
    expect(call).toMatchObject({ model: 'Offer', method: 'findById' });
    const id = (call.filter as { _id: unknown })._id;
    expect(id).toBeInstanceOf(Types.ObjectId);
    expect((id as Types.ObjectId).toHexString()).toBe(ID);
    expect(call.chain).toEqual(['lean', 'then']);
  });

  it('sends nothing for a text that is not an id', async () => {
    const { models, adapter } = adapterOn();
    await expect(adapter.findProgramme('not-an-id')).resolves.toBeNull();
    expect(models.calls).toEqual([]);
  });

  it('saves the app link with one updateOne: the id as given and the link, nothing else', async () => {
    const { models, adapter } = adapterOn();
    const updateOne = jest.spyOn(models.offers, 'updateOne');
    await adapter.saveAppLink(ID, 'https://app.example.invalid/x');
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne.mock.calls[0]).toStrictEqual([
      { _id: ID },
      { $set: { app_deeplink: 'https://app.example.invalid/x' } },
    ]);
    expect(models.calls[0].chain).toEqual(['then']);
  });

  it('saves the partner refresh with one updateOne: the id as given and the patch, nothing else', async () => {
    const { models, adapter } = adapterOn();
    const updateOne = jest.spyOn(models.offers, 'updateOne');
    const patch = {
      commissions: [{ Commission: '4%' }],
      commission_store: 2.8,
    };
    await adapter.savePartnerRefresh(ID, patch);
    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne.mock.calls[0]).toStrictEqual([
      { _id: ID },
      { $set: patch },
    ]);
    expect(models.calls[0].chain).toEqual(['then']);
  });

  it('reads Fee Structure for the flag on the Fee Structure model, with no filter', async () => {
    process.env[SWITCH] = '1';
    const { models, adapter } = adapterOn();
    const findOne = jest.spyOn(models.feeRates, 'findOne');
    await adapter.manualFeePercent();
    expect(findOne).toHaveBeenCalledTimes(1);
    expect(findOne.mock.calls[0]).toEqual([]);
    expect(models.calls).toHaveLength(1);
    expect(models.calls[0]).toMatchObject({
      model: 'FeeRate',
      chain: ['lean', 'then'],
    });
  });

  it('reads no Fee Structure while the switch is off', async () => {
    delete process.env[SWITCH];
    const { models, adapter } = adapterOn();
    await expect(adapter.manualFeePercent()).resolves.toBeUndefined();
    expect(models.calls).toEqual([]);
  });

  it('reads the programme before the write by the id as given and the flag fields', async () => {
    const { models, adapter } = adapterOn();
    await adapter.manualFeeBefore(ID, 30);
    const [call] = models.calls;
    expect(call).toMatchObject({ model: 'Offer', method: 'findOne' });
    expect(call.filter).toStrictEqual({ _id: ID });
    expect(call.select).toBe(BEFORE_SELECT);
    expect(call.chain).toEqual(['select', 'lean', 'then']);
  });

  it('reads nothing before the write without a fee', async () => {
    const { models, adapter } = adapterOn();
    await expect(adapter.manualFeeBefore(ID, undefined)).resolves.toBeNull();
    expect(models.calls).toEqual([]);
  });

  it.each([
    [
      'findBrandRows',
      (a: MongoCommissionManagementAdapter) => a.findBrandRows(null, 'all'),
    ],
    [
      'findProgramme',
      (a: MongoCommissionManagementAdapter) => a.findProgramme(ID),
    ],
    [
      'saveAppLink',
      (a: MongoCommissionManagementAdapter) => a.saveAppLink(ID, 'x'),
    ],
    [
      'savePartnerRefresh',
      (a: MongoCommissionManagementAdapter) => a.savePartnerRefresh(ID, {}),
    ],
  ])(
    '%s rejects, and does not throw at once, when the model cannot build the call',
    async (_name, call) => {
      const { models, adapter } = adapterOn();
      const broken = new Error('cannot build');
      models.offers.throwAtBuild = broken;
      let pending: Promise<unknown> | undefined;
      expect(() => {
        pending = call(adapter);
      }).not.toThrow();
      await expect(pending).rejects.toBe(broken);
    },
  );

  it('the two flag reads answer nothing, and never reject, when their model cannot build them', async () => {
    process.env[SWITCH] = '1';
    const { models, adapter } = adapterOn();
    const broken = new Error('cannot build');
    models.offers.throwAtBuild = broken;
    models.feeRates.throwAtBuild = broken;
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    try {
      await expect(adapter.manualFeePercent()).resolves.toBeUndefined();
      await expect(adapter.manualFeeBefore(ID, 30)).resolves.toBeNull();
      expect(error.mock.calls.map(([line]) => line)).toEqual([
        'manual_fee_flag_skipped reason=fee_read_failed (Error)',
        'manual_fee_flag_skipped reason=before_read_failed (Error)',
      ]);
    } finally {
      error.mockRestore();
    }
  });
});
