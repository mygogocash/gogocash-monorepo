import { Types } from 'mongoose';

import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { queryReturning } from 'src/test-support/query-returning';

import { ConversionIngestService } from './conversion-ingest.service';

/**
 * #4336 slice C, AC 7 and 16: a partner order for a click made by an account
 * that was later merged into another one is stored on the KEPT account, by
 * the nightly pull and by a postback alike. The spec's risk: "Without
 * forwarding, the nightly pull would put conversions back on the closed
 * account". Chains are followed, the switch is not read, and a merge link
 * that cannot be followed refuses the write instead of guessing.
 */
type Row = Record<string, unknown> & { _id: Types.ObjectId };

describe('conversion ingest > orders for a merged account (#4336 slice C)', () => {
  let users: Row[];
  const userModel = {
    findById: jest.fn((id: unknown) =>
      queryReturning(
        users.find((row) => row._id.toHexString() === String(id)) ?? null,
      ),
    ),
  };
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(null)),
    findOneAndUpdate: jest.fn(),
    // The postback lane records the partner's word after the write.
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
  };
  const offerModel = {
    findOne: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ merchant_id: 77 }),
      }),
    }),
  };
  const deeplinkModel = {
    exists: jest.fn().mockResolvedValue({ _id: 'dl-stub' }),
    findOne: jest.fn(() => queryReturning({ _id: 'dl-stub' })),
  };
  const lifecycle = { ingest: jest.fn() };

  function makeService(): ConversionIngestService {
    return new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      deeplinkModel as never,
      userModel as never,
      lifecycle as unknown as QuestConversionLifecycleService,
    );
  }

  /** What the lifecycle was asked to store, last call. */
  const stored = (): Record<string, unknown> => {
    const calls = lifecycle.ingest.mock.calls;
    return calls[calls.length - 1][0] as Record<string, unknown>;
  };

  const pulledRow = (owner: Types.ObjectId | string) => ({
    conversion_id: 984336,
    offer_id: 10,
    offer_name: 'Shopee TH - CPS',
    conversion_status: 'pending',
    currency: 'THB',
    sale_amount: 1000,
    payout: 50,
    base_payout: 50,
    bonus_payout: 0,
    datetime_conversion: '2026-11-01T00:00:00.000Z',
    aff_sub1: `user_id:${String(owner)}`,
  });

  const member = (fields: Record<string, unknown> = {}): Row => ({
    _id: new Types.ObjectId(),
    market: 'TH',
    ...fields,
  });

  const originalSwitch = process.env.MEMBER_MERGE_ENABLED;
  beforeEach(() => {
    jest.clearAllMocks();
    // AC 16: the switch is never read; forwarding follows the data.
    delete process.env.MEMBER_MERGE_ENABLED;
    lifecycle.ingest.mockResolvedValue({
      outcome: 'applied',
      transition_version: 1,
    });
  });
  afterAll(() => {
    if (originalSwitch === undefined) delete process.env.MEMBER_MERGE_ENABLED;
    else process.env.MEMBER_MERGE_ENABLED = originalSwitch;
  });

  it('given a pulled order tagged for a closed account > then it is stored on the kept account, both owner fields', async () => {
    const kept = member();
    const closed = member({ merged_into_user_id: kept._id });
    users = [closed, kept];

    await makeService().upsertConversion(pulledRow(closed._id));

    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(String(stored().user_id)).toBe(kept._id.toHexString());
    expect(stored().aff_sub1).toBe(`user_id:${kept._id.toHexString()}`);
    // The amounts are the partner's, unchanged.
    expect(stored()).toEqual(
      expect.objectContaining({ payout: 50, sale_amount: 1000 }),
    );
  });

  it('given a postback for a closed account click > then it is stored on the kept account', async () => {
    const kept = member();
    const closed = member({ merged_into_user_id: kept._id });
    users = [closed, kept];

    await makeService().upsertFromPostback({
      offer_id: '10',
      transaction_id: 'tx-4336',
      conversion_id: '984337',
      aff_sub: `user_id:${closed._id.toHexString()}`,
      status: 'pending',
      payout: '50',
      sale_amount: '1000',
      currency: 'THB',
      datetime_conversion: '2026-11-01 00:00:00',
    });

    expect(lifecycle.ingest).toHaveBeenCalled();
    expect(String(stored().user_id)).toBe(kept._id.toHexString());
    expect(stored().aff_sub1).toBe(`user_id:${kept._id.toHexString()}`);
  });

  it('given A merged into B, then B into C (pointer stored as a string) > then C', async () => {
    const c = member();
    const b = member({ merged_into_user_id: c._id.toHexString() });
    const a = member({ merged_into_user_id: b._id });
    users = [a, b, c];

    await makeService().upsertConversion(pulledRow(a._id));

    expect(String(stored().user_id)).toBe(c._id.toHexString());
    expect(stored().aff_sub1).toBe(`user_id:${c._id.toHexString()}`);
  });

  it('given the owner was never merged > then the row is stored as tagged', async () => {
    const live = member();
    users = [live];

    await makeService().upsertConversion(pulledRow(live._id));

    expect(String(stored().user_id)).toBe(live._id.toHexString());
    expect(stored().aff_sub1).toBe(`user_id:${live._id.toHexString()}`);
  });

  it('given an owner with no account > then the row is stored as tagged (the existing rules apply)', async () => {
    users = [];
    const unknown = new Types.ObjectId();

    await makeService().upsertConversion(pulledRow(unknown));

    expect(String(stored().user_id)).toBe(unknown.toHexString());
  });

  it.each([
    ['a malformed pointer', () => 'Somchai'],
    ['a pointer to no account', () => new Types.ObjectId()],
  ])(
    'given the closed account holds %s > then the write is refused and nothing is stored (#5165 L4)',
    async (_label, pointer) => {
      const closed = member({ merged_into_user_id: pointer() });
      users = [closed];

      await expect(
        makeService().upsertConversion(pulledRow(closed._id)),
      ).rejects.toMatchObject({ name: 'MergedAccountUnresolvedError' });
      expect(lifecycle.ingest).not.toHaveBeenCalled();
    },
  );
});
