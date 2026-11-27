import { classifyRejectionReason } from 'src/common/conversion-rejection-reason';

import { MongoRejectionReasonAdapter } from './rejection-reason.mongo.adapter';
import {
  RejectionNoteMapError,
  RejectionReasonService,
} from './rejection-reason.service';

type Row = Record<string, unknown>;

function leanExec<T>(value: T) {
  return { lean: () => ({ exec: () => Promise.resolve(value) }) };
}

function makeModels(mappings: Row[] = []) {
  const unmapped = {
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
    updateMany: jest.fn().mockResolvedValue({ acknowledged: true }),
    find: jest.fn().mockReturnValue({
      sort: jest.fn().mockReturnValue({
        limit: jest.fn().mockReturnValue(leanExec([])),
      }),
    }),
  };
  const map = {
    find: jest.fn().mockReturnValue(leanExec(mappings)),
    findOneAndUpdate: jest.fn().mockReturnValue(leanExec(null)),
  };
  return {
    unmapped,
    map,
    service: new RejectionReasonService(
      new MongoRejectionReasonAdapter(unmapped as never, map as never),
    ),
  };
}

describe('RejectionReasonService (#3131)', () => {
  describe('stampAndQueue', () => {
    it('types the known Involve note and does not queue it', async () => {
      const { service, unmapped } = makeModels();
      const conversion: Row = {
        conversion_id: 1,
        conversion_status: 'rejected',
        affiliate_remarks: 'Not match with advertiser report',
        payout: 12.5,
        sale_amount: 100,
      };

      await service.stampAndQueue(conversion);

      expect(conversion).toEqual({
        conversion_id: 1,
        conversion_status: 'rejected',
        affiliate_remarks: 'Not match with advertiser report',
        payout: 12.5,
        sale_amount: 100,
        rejection_reason_type: 'shop_cant_find',
      });
      expect(unmapped.updateOne).not.toHaveBeenCalled();
    });

    it('types an unknown note other and queues it once per order', async () => {
      const { service, unmapped } = makeModels();
      const conversion: Row = {
        conversion_id: 99,
        conversion_status: 'rejected',
        affiliate_remarks: '  Invalid transaction per advertiser ',
      };

      await service.stampAndQueue(conversion, 'involve');

      expect(conversion.rejection_reason_type).toBe('other');
      expect(unmapped.updateOne).toHaveBeenCalledTimes(2);
      const [upsertFilter, upsert, upsertOptions] =
        unmapped.updateOne.mock.calls[0];
      expect(upsertFilter).toEqual({
        note_key: 'invalid transaction per advertiser',
      });
      expect(upsert.$set).toEqual(
        expect.objectContaining({
          sample_note: 'Invalid transaction per advertiser',
          source: 'involve',
        }),
      );
      // A closed row is never reopened by a later sighting.
      expect(upsert.$set).not.toHaveProperty('open');
      expect(upsert.$setOnInsert).toEqual(
        expect.objectContaining({ open: true, sightings: 0 }),
      );
      expect(upsertOptions).toEqual({ upsert: true });
      // The order is counted only when it is not already an example.
      const [countFilter, count] = unmapped.updateOne.mock.calls[1];
      expect(countFilter).toEqual({
        note_key: 'invalid transaction per advertiser',
        example_conversion_ids: { $ne: 99 },
      });
      expect(count.$inc).toEqual({ sightings: 1 });
      expect(count.$push.example_conversion_ids.$each).toEqual([99]);
    });

    it('leaves an open order exactly as it came in', async () => {
      const { service, unmapped, map } = makeModels();
      const conversion: Row = {
        conversion_status: 'pending',
        affiliate_remarks: 'Not match with advertiser report',
      };

      await service.stampAndQueue(conversion);

      expect(conversion).not.toHaveProperty('rejection_reason_type');
      expect(map.find).not.toHaveBeenCalled();
      expect(unmapped.updateOne).not.toHaveBeenCalled();
    });

    it('never types a payout GoGoCash minted', async () => {
      const { service } = makeModels();
      const conversion: Row = {
        conversion_status: 'rejected',
        offer_name: 'referral_bonus_conversion',
      };

      await service.stampAndQueue(conversion);

      expect(conversion).not.toHaveProperty('rejection_reason_type');
    });

    it('still types the order when the team mappings cannot be read', async () => {
      const { service, map } = makeModels();
      map.find.mockReturnValue({
        lean: () => ({ exec: () => Promise.reject(new Error('mongo down')) }),
      });
      const conversion: Row = {
        conversion_status: 'cancelled',
        affiliate_remarks: '',
      };

      await expect(service.stampAndQueue(conversion)).resolves.toBeUndefined();
      expect(conversion.rejection_reason_type).toBe('cancelled_or_returned');
    });

    it('does not fail the ingest when the team list write fails', async () => {
      const { service, unmapped } = makeModels();
      unmapped.updateOne.mockRejectedValue(new Error('write conflict'));
      const conversion: Row = {
        conversion_status: 'rejected',
        affiliate_remarks: 'Some brand-new partner wording',
      };

      await expect(service.stampAndQueue(conversion)).resolves.toBeUndefined();
      expect(conversion.rejection_reason_type).toBe('other');
    });

    it('uses a team mapping', async () => {
      const { service } = makeModels([
        { note_key: 'weird partner wording', type: 'item_no_earn' },
        { note_key: 'ignored', type: 'not-a-type' },
      ]);
      const conversion: Row = {
        conversion_status: 'rejected',
        affiliate_remarks: 'Weird partner wording.',
      };

      await service.stampAndQueue(conversion);

      expect(conversion.rejection_reason_type).toBe('item_no_earn');
    });

    it('types an Optimise rejection from its code and an AccessTrade cancel from its word (#3131 S1)', async () => {
      const { service, unmapped } = makeModels();
      const optimiseRow: Row = {
        conversion_id: 7,
        conversion_status: 'rejected',
        raw: {
          status: 'rejected',
          rejectionCode: 321,
          source: 'optimise_pull',
        },
      };
      const accesstradeRow: Row = {
        conversion_id: 8,
        conversion_status: 'rejected',
        raw: { status: 'cancel', source: 'accesstrade_pull' },
      };

      await service.stampAndQueue(optimiseRow, 'optimise');
      await service.stampAndQueue(accesstradeRow, 'accesstrade');

      expect(optimiseRow.rejection_reason_type).toBe('cancelled_or_returned');
      expect(accesstradeRow.rejection_reason_type).toBe(
        'cancelled_or_returned',
      );
      expect(unmapped.updateOne).not.toHaveBeenCalled();
    });

    it('PIN: queues an Optimise note the rules cannot sort under the optimise source', async () => {
      const { service, unmapped } = makeModels();
      const conversion: Row = {
        conversion_id: 9,
        conversion_status: 'rejected',
        affiliate_remarks: 'Advertiser review outcome 7',
        raw: { status: 'rejected' },
      };

      await service.stampAndQueue(conversion, 'optimise');

      expect(conversion.rejection_reason_type).toBe('other');
      expect(unmapped.updateOne.mock.calls[0][1].$set).toEqual(
        expect.objectContaining({ source: 'optimise' }),
      );
    });
  });

  describe('mapNote', () => {
    it('saves the mapping, closes every list row for the note and drops the cache', async () => {
      const { service, unmapped, map } = makeModels();
      map.findOneAndUpdate.mockReturnValue(
        leanExec({ note_key: 'weird partner wording', type: 'other' }),
      );
      await service.loadOverrides();
      map.find.mockReturnValue(
        leanExec([{ note_key: 'weird partner wording', type: 'item_no_earn' }]),
      );

      const result = await service.mapNote({
        note: '  Weird partner   wording. ',
        type: 'item_no_earn',
        actorId: 'admin-1',
      });

      expect(result).toEqual({
        note_key: 'weird partner wording',
        type: 'item_no_earn',
        previous_type: 'other',
      });
      expect(map.findOneAndUpdate).toHaveBeenCalledWith(
        { note_key: 'weird partner wording' },
        {
          $set: expect.objectContaining({
            type: 'item_no_earn',
            mapped_by: 'admin-1',
          }),
        },
        { upsert: true, returnDocument: 'before' },
      );
      expect(unmapped.updateMany).toHaveBeenCalledWith(
        { note_key: 'weird partner wording' },
        {
          $set: expect.objectContaining({
            open: false,
            mapped_type: 'item_no_earn',
            mapped_by: 'admin-1',
          }),
        },
      );
      const reloaded = await service.loadOverrides();
      expect(map.find).toHaveBeenCalledTimes(2);
      expect(
        classifyRejectionReason({
          note: 'Weird partner wording',
          overrides: reloaded,
        }).type,
      ).toBe('item_no_earn');
    });

    it('refuses an empty note or an unknown type', async () => {
      const { service, map } = makeModels();
      await expect(
        service.mapNote({ note: '   ', type: 'other', actorId: 'a' }),
      ).rejects.toBeInstanceOf(RejectionNoteMapError);
      await expect(
        service.mapNote({
          note: 'x',
          type: 'bogus' as never,
          actorId: 'a',
        }),
      ).rejects.toBeInstanceOf(RejectionNoteMapError);
      expect(map.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('listOpen', () => {
    it('bounds the limit and returns plain rows', async () => {
      const { service, unmapped } = makeModels();
      const limit = jest.fn().mockReturnValue(
        leanExec([
          {
            note_key: 'n',
            sample_note: 'N',
            sightings: 3,
            first_seen_at: new Date('2026-10-01T00:00:00Z'),
            last_seen_at: new Date('2026-10-02T00:00:00Z'),
            example_conversion_ids: [1, '2', 'x'],
          },
        ]),
      );
      unmapped.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({ limit }),
      });

      const rows = await service.listOpen(10_000);

      expect(unmapped.find).toHaveBeenCalledWith({ open: true });
      expect(limit).toHaveBeenCalledWith(500);
      expect(rows).toEqual([
        expect.objectContaining({
          note_key: 'n',
          source: 'involve',
          sightings: 3,
          example_conversion_ids: [1, 2],
        }),
      ]);
      await service.listOpen();
      expect(limit).toHaveBeenLastCalledWith(100);
    });
  });

  describe('listMapped (#4201)', () => {
    it('returns saved maps with closed-list sample and sightings', async () => {
      const { service, unmapped, map } = makeModels();
      const mappedAt = new Date('2026-10-20T07:00:00.000Z');
      const limit = jest.fn().mockReturnValue(
        leanExec([
          {
            note_key: 'weird partner wording',
            type: 'item_no_earn',
            mapped_by: 'admin-1',
            mapped_at: mappedAt,
          },
          {
            note_key: 'typed before list',
            type: 'other',
            mapped_by: 'admin-2',
            mapped_at: new Date('2026-10-01T00:00:00.000Z'),
          },
        ]),
      );
      map.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({ limit }),
      });
      unmapped.find.mockReturnValue(
        leanExec([
          {
            note_key: 'weird partner wording',
            sample_note: 'Weird partner wording',
            source: 'involve',
            sightings: 4,
          },
        ]),
      );

      const rows = await service.listMapped(50);

      expect(limit).toHaveBeenCalledWith(50);
      expect(rows).toEqual([
        {
          note_key: 'weird partner wording',
          sample_note: 'Weird partner wording',
          source: 'involve',
          type: 'item_no_earn',
          mapped_by: 'admin-1',
          mapped_at: mappedAt,
          sightings: 4,
        },
        {
          note_key: 'typed before list',
          sample_note: null,
          source: null,
          type: 'other',
          mapped_by: 'admin-2',
          mapped_at: new Date('2026-10-01T00:00:00.000Z'),
          sightings: 0,
        },
      ]);
    });

    it('bounds an oversize limit like listOpen', async () => {
      const { service, map } = makeModels();
      const limit = jest.fn().mockReturnValue(leanExec([]));
      map.find.mockReturnValue({
        sort: jest.fn().mockReturnValue({ limit }),
      });
      await service.listMapped(9_999);
      expect(limit).toHaveBeenCalledWith(500);
    });
  });
});
