import { Types } from 'mongoose';

import { offerTermsVersionRecord } from '../withdraw/brand-terms-versions';
import { listOfferTermsHistory } from './offer-terms-history';

function fakeModel(rows: Record<string, unknown>[], total = rows.length) {
  const chain = {
    sort: jest.fn().mockReturnThis(),
    limit: jest.fn().mockReturnThis(),
    lean: jest.fn().mockResolvedValue(rows),
  };
  return {
    chain,
    model: {
      find: jest.fn().mockReturnValue(chain),
      countDocuments: jest.fn().mockResolvedValue(total),
    },
  };
}

describe('listOfferTermsHistory (#3106)', () => {
  it('listOfferTermsHistory > given an Involve offer > then it reads its versions by the stamp join key and its own _id, newest first, 50 at most', async () => {
    const { model, chain } = fakeModel([]);
    const _id = new Types.ObjectId();
    await listOfferTermsHistory(model as never, {
      _id,
      source: 'involve',
      offer_id: 5031,
    });
    const key = {
      scope: 'offer',
      offer_source: 'involve',
      offer_id: 5031,
      offer_ref: _id,
    };
    expect(model.find).toHaveBeenCalledWith(key);
    expect(chain.sort).toHaveBeenCalledWith({ effective_from: -1, _id: -1 });
    expect(chain.limit).toHaveBeenCalledWith(50);
    expect(model.countDocuments).toHaveBeenCalledWith(key);
  });

  it('listOfferTermsHistory > given an offer stored without a source > then it reads the involve key, as a save records it', async () => {
    const { model } = fakeModel([]);
    const _id = new Types.ObjectId();
    await listOfferTermsHistory(model as never, { _id, offer_id: 5031 });
    expect(model.find).toHaveBeenCalledWith({
      scope: 'offer',
      offer_source: 'involve',
      offer_id: 5031,
      offer_ref: _id,
    });
  });

  it('listOfferTermsHistory > given an Optimise offer > then it reads the key offerTermsVersionRecord writes for it', async () => {
    const before = {
      _id: new Types.ObjectId(),
      source: 'optimise',
      offer_id: 77,
      max_cap: 0,
      commission_store: 5,
    };
    const record = offerTermsVersionRecord({
      before,
      after: { max_cap: 10, commission_store: 5 },
      effectiveFrom: new Date('2026-10-28T03:15:00.000Z'),
    });
    expect(record).toMatchObject({
      scope: 'offer',
      offer_source: 'optimise',
      offer_id: 77,
    });
    const { model } = fakeModel([]);
    await listOfferTermsHistory(model as never, before);
    expect(model.find).toHaveBeenCalledWith({
      scope: record.scope,
      offer_source: record.offer_source,
      offer_id: record.offer_id,
      offer_ref: record.offer_ref,
    });
  });

  it.each([
    ['a string', '5031'],
    ['not a finite number', Number.NaN],
    ['missing', undefined],
  ])(
    'listOfferTermsHistory > given an offer whose offer id is %s > then it reads the versions a save records for it, under a null offer id and its own _id',
    async (_label, offerId) => {
      const before = {
        _id: new Types.ObjectId(),
        source: 'involve',
        offer_id: offerId as unknown,
        max_cap: 0,
        commission_store: 5,
      };
      const record = offerTermsVersionRecord({
        before,
        after: { max_cap: 0, commission_store: 7 },
        effectiveFrom: new Date('2026-10-28T03:15:00.000Z'),
      });
      expect(record).toMatchObject({
        scope: 'offer',
        offer_source: 'involve',
        offer_id: null,
        offer_ref: before._id,
      });
      const versionId = new Types.ObjectId();
      const { model, chain } = fakeModel(
        [
          {
            _id: versionId,
            effective_from: new Date('2026-10-28T03:15:00.000Z'),
            before: { max_cap: 0, member_rate: 5 },
            after: { max_cap: 0, member_rate: 7 },
            actor_id: 'admin-7',
            actor_label: 'ploy.k',
            actor_role: 'superadmin',
          },
        ],
        1,
      );

      const result = await listOfferTermsHistory(model as never, before);

      const key = {
        scope: 'offer',
        offer_source: 'involve',
        offer_id: null,
        offer_ref: before._id,
      };
      expect(model.find).toHaveBeenCalledWith(key);
      expect(model.countDocuments).toHaveBeenCalledWith(key);
      expect(chain.sort).toHaveBeenCalledWith({ effective_from: -1, _id: -1 });
      expect(chain.limit).toHaveBeenCalledWith(50);
      expect(result).toEqual({
        total: 1,
        data: [
          {
            id: versionId.toHexString(),
            effective_from: '2026-10-28T03:15:00.000Z',
            actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
            before: { max_cap: 0, member_rate: 5 },
            after: { max_cap: 0, member_rate: 7 },
          },
        ],
      });
    },
  );

  it('listOfferTermsHistory > given stored versions > then each reads as when it took effect, who saved it, and the terms before and after', async () => {
    const id = new Types.ObjectId();
    const { model } = fakeModel(
      [
        {
          _id: id,
          scope: 'offer',
          effective_from: new Date('2026-10-28T03:15:00.000Z'),
          recorded_at: new Date('2026-10-28T03:15:01.000Z'),
          before: { max_cap: null, member_rate: 7 },
          after: { max_cap: 10, member_rate: 7 },
          actor_id: 'admin-7',
          actor_label: 'ploy.k',
          actor_role: 'superadmin',
          offer_source: 'involve',
          offer_id: 5031,
        },
      ],
      3,
    );
    const result = await listOfferTermsHistory(model as never, {
      _id: new Types.ObjectId(),
      source: 'involve',
      offer_id: 5031,
    });
    expect(result).toEqual({
      total: 3,
      data: [
        {
          id: id.toHexString(),
          effective_from: '2026-10-28T03:15:00.000Z',
          actor: { id: 'admin-7', label: 'ploy.k', role: 'superadmin' },
          before: { max_cap: null, member_rate: 7 },
          after: { max_cap: 10, member_rate: 7 },
        },
      ],
    });
  });

  it('listOfferTermsHistory > given a version with unreadable values > then they read as null, never as a guess', async () => {
    const id = new Types.ObjectId();
    const { model } = fakeModel([
      {
        _id: id,
        effective_from: 'not a date',
        before: { max_cap: '10', member_rate: Number.NaN },
        after: null,
        actor_id: null,
        actor_label: '',
      },
    ]);
    const result = await listOfferTermsHistory(model as never, {
      _id: new Types.ObjectId(),
      source: 'involve',
      offer_id: 5031,
    });
    expect(result.data).toEqual([
      {
        id: id.toHexString(),
        effective_from: null,
        actor: { id: null, label: null, role: null },
        before: { max_cap: null, member_rate: null },
        after: { max_cap: null, member_rate: null },
      },
    ]);
  });
});
