import {
  parseRejectionReasonBackfillOptions,
  rejectionReasonBackfillFilter,
  runRejectionReasonBackfill,
  type RejectionReasonBackfillRow,
} from './rejection-reason-backfill';
import { createMongoRejectionReasonBackfillStore } from './rejection-reason-backfill.mongo.adapter';

function makeDeps(
  rows: RejectionReasonBackfillRow[],
  overrides: Record<string, string> = {},
) {
  const find = jest.fn(() => ({
    lean: () => ({
      cursor: () =>
        (async function* () {
          for (const row of rows) yield row;
        })(),
    }),
  }));
  const updateOne = jest.fn().mockResolvedValue({ modifiedCount: 1 });
  const rejectionReasons = {
    loadOverrides: jest.fn().mockResolvedValue(overrides),
    queueUnmapped: jest.fn().mockResolvedValue(undefined),
  };
  return {
    find,
    updateOne,
    rejectionReasons,
    deps: {
      store: createMongoRejectionReasonBackfillStore({ find, updateOne }),
      rejectionReasons,
    },
  };
}

const rows: RejectionReasonBackfillRow[] = [
  {
    _id: 'a',
    conversion_id: 1,
    conversion_status: 'rejected',
    affiliate_remarks: 'Not match with advertiser report',
  },
  {
    _id: 'b',
    conversion_id: 2,
    conversion_status: 'cancelled',
    affiliate_remarks: '',
  },
  {
    _id: 'c',
    conversion_id: 3,
    conversion_status: 'rejected',
    affiliate_remarks: 'Brand-new partner wording',
  },
];

describe('rejection reason backfill (#3131)', () => {
  it('is a dry run unless --apply is passed, and --dry-run wins', () => {
    expect(parseRejectionReasonBackfillOptions([])).toEqual({
      apply: false,
      includeOther: false,
    });
    expect(parseRejectionReasonBackfillOptions(['--apply']).apply).toBe(true);
    expect(
      parseRejectionReasonBackfillOptions(['--apply', '--dry-run']).apply,
    ).toBe(false);
    expect(
      parseRejectionReasonBackfillOptions(['--include-other']).includeOther,
    ).toBe(true);
  });

  it('selects untyped store refusals only, never a minted payout', () => {
    expect(rejectionReasonBackfillFilter({ includeOther: false })).toEqual({
      conversion_status: {
        $in: ['rejected', 'failed', 'cancelled', 'declined', 'reversed'],
      },
      quest_synthetic_reward: { $ne: true },
      offer_name: {
        $nin: ['reward_conversion_quest', 'referral_bonus_conversion'],
      },
      rejection_reason_type: null,
    });
    expect(
      rejectionReasonBackfillFilter({ includeOther: true })
        .rejection_reason_type,
    ).toEqual({ $in: [null, 'other'] });
  });

  it('dry run counts what it would type and writes nothing', async () => {
    const { deps, updateOne, rejectionReasons } = makeDeps(rows);

    const report = await runRejectionReasonBackfill(deps, {
      apply: false,
      includeOther: false,
    });

    expect(report).toEqual({
      mode: 'dry_run',
      include_other: false,
      scanned: 3,
      unchanged: 0,
      typed: { shop_cant_find: 1, cancelled_or_returned: 1, other: 1 },
      skipped_changed: 0,
      unmapped_notes: 1,
      errors: 0,
    });
    expect(updateOne).not.toHaveBeenCalled();
    expect(rejectionReasons.queueUnmapped).not.toHaveBeenCalled();
  });

  it('apply sets only the type, guarded on the status and type it read', async () => {
    const { deps, updateOne, rejectionReasons } = makeDeps(rows);

    const report = await runRejectionReasonBackfill(deps, {
      apply: true,
      includeOther: false,
    });

    expect(updateOne).toHaveBeenCalledTimes(3);
    expect(updateOne).toHaveBeenCalledWith(
      { _id: 'a', conversion_status: 'rejected', rejection_reason_type: null },
      { $set: { rejection_reason_type: 'shop_cant_find' } },
    );
    for (const [, update] of updateOne.mock.calls) {
      expect(Object.keys(update)).toEqual(['$set']);
      expect(Object.keys(update.$set)).toEqual(['rejection_reason_type']);
    }
    expect(rejectionReasons.queueUnmapped).toHaveBeenCalledTimes(1);
    expect(rejectionReasons.queueUnmapped).toHaveBeenCalledWith(
      expect.objectContaining({
        noteKey: 'brand-new partner wording',
        conversionId: 3,
        source: 'involve',
      }),
    );
    expect(report.typed).toEqual({
      shop_cant_find: 1,
      cancelled_or_returned: 1,
      other: 1,
    });
  });

  it('re-types an other row after a team mapping, skips an unchanged one, and counts a raced write', async () => {
    const { deps, updateOne } = makeDeps(
      [
        {
          _id: 'd',
          conversion_status: 'rejected',
          affiliate_remarks: 'Weird partner wording',
          rejection_reason_type: 'other',
        },
        {
          _id: 'e',
          conversion_status: 'rejected',
          affiliate_remarks: 'Unknown words',
          rejection_reason_type: 'other',
        },
      ],
      { 'weird partner wording': 'item_no_earn' },
    );
    updateOne.mockResolvedValueOnce({ modifiedCount: 0 });

    const report = await runRejectionReasonBackfill(deps, {
      apply: true,
      includeOther: true,
    });

    expect(updateOne).toHaveBeenCalledTimes(1);
    expect(updateOne).toHaveBeenCalledWith(
      {
        _id: 'd',
        conversion_status: 'rejected',
        rejection_reason_type: 'other',
      },
      { $set: { rejection_reason_type: 'item_no_earn' } },
    );
    expect(report.unchanged).toBe(1);
    expect(report.skipped_changed).toBe(1);
    expect(report.typed).toEqual({});
  });

  it("reads the partner's own code and status word from raw, as ingest does (#3131 S1)", async () => {
    const { deps, find, updateOne } = makeDeps([
      {
        _id: 'f',
        conversion_status: 'rejected',
        rejection_reason_type: 'other',
        source: 'optimise',
        raw: { status: 'rejected', rejectionCode: 331 },
      },
      {
        _id: 'g',
        conversion_status: 'rejected',
        rejection_reason_type: null,
        source: 'accesstrade',
        raw: { status: 'cancel' },
      },
    ]);

    const report = await runRejectionReasonBackfill(deps, {
      apply: true,
      includeOther: true,
    });

    expect(updateOne).toHaveBeenCalledWith(
      {
        _id: 'f',
        conversion_status: 'rejected',
        rejection_reason_type: 'other',
      },
      { $set: { rejection_reason_type: 'item_no_earn' } },
    );
    expect(updateOne).toHaveBeenCalledWith(
      { _id: 'g', conversion_status: 'rejected', rejection_reason_type: null },
      { $set: { rejection_reason_type: 'cancelled_or_returned' } },
    );
    expect(report.typed).toEqual({ item_no_earn: 1, cancelled_or_returned: 1 });
    const projection = (find.mock.calls[0] as unknown[])[1];
    expect(projection).toEqual({
      _id: 1,
      conversion_id: 1,
      conversion_status: 1,
      affiliate_remarks: 1,
      rejection_reason_type: 1,
      source: 1,
      'raw.status': 1,
      'raw.conversion_status': 1,
      'raw.rejectionCode': 1,
    });
  });
});
