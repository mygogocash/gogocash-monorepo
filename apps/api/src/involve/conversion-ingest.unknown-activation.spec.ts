import { Types } from 'mongoose';

import { ConversionIngestService } from './conversion-ingest.service';

/**
 * #4157: the nightly re-read asks which never-stored Involve rows of an older
 * month ingest would hold as `activation_receipt_unresolved` with no member to
 * act for. Those rows are legacy partner history and stay out of quarantine.
 * Every other row keeps its normal ingest path.
 */
const MEMBER_ID = 'aaaaaaaaaaaaaaaaaaaa4157';
const GONE_MEMBER_ID = 'bbbbbbbbbbbbbbbbbbbb4157';
const HELD_ACTIVATION = 'cccccccccccccccccccc4157';
const UNKNOWN_ACTIVATION = 'dddddddddddddddddddd4157';

type Row = Record<string, unknown>;

function modelHolding(ids: string[]) {
  return {
    find: jest.fn((filter: { _id: { $in: Types.ObjectId[] } }) => ({
      lean: () => ({
        exec: async () =>
          filter._id.$in
            .map((id) => String(id))
            .filter((id) => ids.includes(id))
            .map((id) => ({ _id: new Types.ObjectId(id) })),
      }),
    })),
  };
}

function build(withActivationModel = true) {
  const userModel = modelHolding([MEMBER_ID]);
  const activationEventModel = modelHolding([HELD_ACTIVATION]);
  const service = new ConversionIngestService(
    {} as never,
    {} as never,
    {} as never,
    userModel as never,
    undefined,
    undefined,
    undefined,
    withActivationModel ? (activationEventModel as never) : undefined,
  );
  return { service, userModel, activationEventModel };
}

function row(conversionId: number, affSub1: string, affSub2: string): Row {
  return {
    conversion_id: conversionId,
    conversion_status: 'pending',
    aff_sub1: affSub1,
    aff_sub2: affSub2,
  };
}

describe('ConversionIngestService.involveRowsWithUnknownActivation (#4157)', () => {
  it('names only rows whose activation we do not hold and whose aff_sub1 names no stored member', async () => {
    const { service } = build();

    const unknown = await service.involveRowsWithUnknownActivation([
      // Legacy shape: aff_sub1 is not our member tag, activation unknown.
      row(1, 'ab.12345678901', UNKNOWN_ACTIVATION),
      // Member tag for an account we do not hold, activation unknown.
      row(2, `user_id:${GONE_MEMBER_ID}`, UNKNOWN_ACTIVATION),
      // A real member with an unknown activation: a case for the team.
      row(3, `user_id:${MEMBER_ID}`, UNKNOWN_ACTIVATION),
      // An activation we hold.
      row(4, 'ab.12345678901', HELD_ACTIVATION),
      // Untagged and guest rows: a reviewed claim-attach can settle them.
      row(5, '', ''),
      row(6, 'user_id:guest', 'not-an-activation'),
      // Case does not matter for either id.
      row(7, `user_id:${MEMBER_ID.toUpperCase()}`, UNKNOWN_ACTIVATION),
      row(8, 'ab.12345678901', ` ${HELD_ACTIVATION.toUpperCase()} `),
    ]);

    expect([...unknown].sort()).toEqual(['1', '2']);
  });

  it('reads each store once per page and skips a read with nothing to look up', async () => {
    const { service, userModel, activationEventModel } = build();

    await service.involveRowsWithUnknownActivation([
      row(1, 'ab.1', UNKNOWN_ACTIVATION),
      row(2, 'ab.2', UNKNOWN_ACTIVATION),
      row(3, 'ab.3', HELD_ACTIVATION),
    ]);
    expect(activationEventModel.find).toHaveBeenCalledTimes(1);
    expect(userModel.find).not.toHaveBeenCalled();

    expect(
      await service.involveRowsWithUnknownActivation([row(4, '', '')]),
    ).toEqual(new Set());
    expect(activationEventModel.find).toHaveBeenCalledTimes(1);
  });

  it('names nothing without the activation model, since ingest then checks no activation', async () => {
    const { service } = build(false);

    expect(
      await service.involveRowsWithUnknownActivation([
        row(1, 'ab.12345678901', UNKNOWN_ACTIVATION),
      ]),
    ).toEqual(new Set());
  });
});
