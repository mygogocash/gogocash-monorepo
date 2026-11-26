import { Logger } from '@nestjs/common';
import { Types } from 'mongoose';

import { MANUAL_OFFER_ACTIVATION_SOURCE } from 'src/gototrack/schemas/gototrack-activation-event.schema';
import { QuestConversionLifecycleService } from 'src/quest-task-engine/conversion-lifecycle.service';
import { queryReturning } from 'src/test-support/query-returning';
import { mergedConversionAttribution } from 'src/withdraw/conversion-user-id.util';

import { MEMBER_CLAIM_ATTRIBUTION_SOURCE } from './claim-attach-unattributed';
import { ConversionIngestService } from './conversion-ingest.service';
import { MongoConversionIngestAdapter } from './conversion-ingest.mongo.adapter';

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
      new MongoConversionIngestAdapter(
        offerModel as never,
        deeplinkModel as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        userModel as never,
      ),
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
    'given the closed account holds %s > then that row is refused, nothing is stored, and the refusal is logged without a member id (#5165 L4, review round 1 money L2)',
    async (_label, pointer) => {
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      const closed = member({ merged_into_user_id: pointer() });
      users = [closed];

      await expect(
        makeService().upsertConversion(pulledRow(closed._id)),
      ).resolves.toBeNull();
      expect(lifecycle.ingest).not.toHaveBeenCalled();
      const line = errors.mock.calls
        .map(([message]) => String(message))
        .find((message) => message.startsWith('conversion_owner_unresolved'));
      expect(line).toContain('conversion_id=984336');
      expect(line).not.toContain(closed._id.toHexString());
      errors.mockRestore();
    },
  );

  // Review round 1 money L2: one broken pointer fails its own row only.
  it('given a pull batch where one row has a broken owner link > then the rows after it are still stored', async () => {
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const broken = member({ merged_into_user_id: 'Somchai' });
    const live = member();
    users = [broken, live];
    const service = makeService();

    // The 12-hourly pull, the Optimise/AccessTrade syncs and the tasks batch
    // all await each row in turn (or in a Promise.all); none catches a throw.
    const first = await service.upsertFromAuthoritativePull(
      pulledRow(broken._id),
      'involve',
    );
    const second = await service.upsertFromAuthoritativePull(
      { ...pulledRow(live._id), conversion_id: 984399 },
      'involve',
    );

    expect(first).toBeNull();
    expect(second).not.toBeNull();
    expect(lifecycle.ingest).toHaveBeenCalledTimes(1);
    expect(String(stored().user_id)).toBe(live._id.toHexString());
    errors.mockRestore();
  });

  it('given a postback whose owner link is broken > then it is acknowledged (skipped), never a 5xx on every resend', async () => {
    const errors = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const broken = member({ merged_into_user_id: 42 });
    users = [broken];

    await expect(
      makeService().upsertFromPostback({
        offer_id: '10',
        transaction_id: 'tx-4336-broken',
        conversion_id: '984338',
        aff_sub: `user_id:${broken._id.toHexString()}`,
        status: 'pending',
        payout: '50',
        sale_amount: '1000',
        currency: 'THB',
        datetime_conversion: '2026-11-01 00:00:00',
      }),
    ).resolves.toBe('skipped');
    expect(lifecycle.ingest).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  // Review round 2 L-d (mutant ING3): only a merge link that cannot be
  // followed is refused quietly. Any other failure (the database is down)
  // still throws, so a pull retries it and a postback is answered 5xx, never
  // acknowledged and dropped.
  it('given the owner lookup fails for another reason (the database is down) > then the write throws, it is not acknowledged and dropped', async () => {
    userModel.findById.mockImplementationOnce(() => {
      throw new Error('mongo down');
    });

    await expect(
      makeService().upsertConversion(pulledRow(new Types.ObjectId())),
    ).rejects.toThrow('mongo down');
    expect(lifecycle.ingest).not.toHaveBeenCalled();
  });

  // Review round 1 money M3: a forwarded row is pinned to the account whose
  // tag or click made it, for the inviter bonus.
  it('given a forwarded row > then it is pinned to the closed account (merged_from_user_id); a never-merged row carries no pin', async () => {
    const kept = member();
    const closed = member({ merged_into_user_id: kept._id });
    const live = member();
    users = [closed, kept, live];
    const service = makeService();

    await service.upsertConversion(pulledRow(closed._id));
    expect(String(stored().merged_from_user_id)).toBe(closed._id.toHexString());

    await service.upsertConversion({
      ...pulledRow(live._id),
      conversion_id: 984400,
    });
    expect(stored().merged_from_user_id).toBeUndefined();
  });

  it('given a partner row that claims its own merge pin > then the pin is dropped (it is ours alone)', async () => {
    const live = member();
    users = [live];

    await makeService().upsertConversion({
      ...pulledRow(live._id),
      merged_from_user_id: new Types.ObjectId(),
    });

    expect(stored().merged_from_user_id).toBeUndefined();
  });
});

/**
 * Review round 1 money M1 (AC 7): an order the merge moved to the kept
 * account (stored `user_id` and `aff_sub1` name K) while the partner still
 * tags the closed account C. Each receipt the stored row carries must still
 * count, so a re-pull or postback lands on K with the same status as a
 * never-merged control. Click lookups (the mint) keep the raw closed id.
 */
describe('conversion ingest > a re-pull of an order the merge moved (#4336 review round 1 money M1)', () => {
  type Row = Record<string, unknown> & { _id: Types.ObjectId };
  let users: Row[];
  let storedRow: Record<string, unknown> | null;
  const userModel = {
    findById: jest.fn((id: unknown) =>
      queryReturning(
        users.find((row) => row._id.toHexString() === String(id)) ?? null,
      ),
    ),
  };
  const conversionModel = {
    findOne: jest.fn(() => queryReturning(storedRow)),
    findOneAndUpdate: jest.fn(),
    updateOne: jest.fn().mockResolvedValue({ acknowledged: true }),
  };
  const offerModel = {
    findOne: jest.fn().mockReturnValue({
      select: jest.fn().mockReturnValue({
        lean: jest.fn().mockResolvedValue({ merchant_id: 77 }),
      }),
    }),
  };
  // No mint for these orders: each stands on its stored receipt.
  const deeplinkModel = {
    exists: jest.fn().mockResolvedValue(null),
    findOne: jest.fn(() => queryReturning(null)),
  };
  const lifecycle = { ingest: jest.fn() };
  const makeService = () =>
    new ConversionIngestService(
      conversionModel as never,
      offerModel as never,
      new MongoConversionIngestAdapter(
        offerModel as never,
        deeplinkModel as never,
        conversionModel as never,
        undefined as never,
        undefined as never,
        userModel as never,
      ),
      userModel as never,
      lifecycle as unknown as QuestConversionLifecycleService,
    );
  const last = () => {
    const calls = lifecycle.ingest.mock.calls;
    return calls[calls.length - 1][0] as Record<string, unknown>;
  };

  const kept = { _id: new Types.ObjectId(), market: 'TH' } as Row;
  const closed = {
    _id: new Types.ObjectId(),
    market: 'TH',
    merged_into_user_id: kept._id,
  } as Row;
  const neverMerged = { ...closed, merged_into_user_id: undefined } as Row;

  const partnerRow = (owner: Types.ObjectId) => ({
    conversion_id: 774336,
    offer_id: 10,
    merchant_id: 77,
    offer_name: 'Shop',
    conversion_status: 'pending',
    currency: 'THB',
    sale_amount: 1000,
    payout: 50,
    base_payout: 50,
    bonus_payout: 0,
    datetime_conversion: '2026-10-01T00:00:00.000Z',
    aff_sub1: `user_id:${owner.toHexString()}`,
  });
  /** The stored row after the merge moved it from C to K. */
  const moved = (row: Record<string, unknown>) => ({
    ...row,
    ...mergedConversionAttribution(row, closed._id, kept._id),
  });

  beforeEach(() => {
    jest.clearAllMocks();
    lifecycle.ingest.mockResolvedValue({
      outcome: 'applied',
      transition_version: 1,
    });
  });

  const releasedStored = (owner: Types.ObjectId) => ({
    conversion_id: 774336,
    source: 'involve',
    conversion_status: 'pending',
    user_id: owner,
    aff_sub1: `user_id:${owner.toHexString()}`,
    flag_reason: 'unmatched_attribution',
    hold_release: {
      at: new Date('2026-10-10'),
      by: 'admin@example.com',
      reason: 'unmatched_attribution',
    },
  });

  it('control, never merged: a released row > then the pull keeps it pending', async () => {
    users = [neverMerged];
    storedRow = releasedStored(closed._id);

    await makeService().upsertFromAuthoritativePull(
      partnerRow(closed._id),
      'involve',
    );

    expect(last().conversion_status).toBe('pending');
  });

  it('moved: a released row the merge moved to K > then the pull keeps it pending, on K', async () => {
    users = [closed, kept];
    storedRow = moved(releasedStored(closed._id));

    await makeService().upsertFromAuthoritativePull(
      partnerRow(closed._id),
      'involve',
    );

    expect(last().conversion_status).toBe('pending');
    expect(last().flag_reason).toBeUndefined();
    expect(String(last().user_id)).toBe(kept._id.toHexString());
  });

  const claimStored = (owner: Types.ObjectId) => ({
    conversion_id: 774336,
    source: 'involve',
    conversion_status: 'pending',
    user_id: owner,
    aff_sub1: `user_id:${owner.toHexString()}`,
    attribution_source: MEMBER_CLAIM_ATTRIBUTION_SOURCE,
  });

  it('control, never merged: a claim-attached row tagged for C > then the pull keeps it pending', async () => {
    users = [neverMerged];
    storedRow = claimStored(closed._id);

    await makeService().upsertFromAuthoritativePull(
      partnerRow(closed._id),
      'involve',
    );

    expect(last().conversion_status).toBe('pending');
  });

  it('moved: a claim-attached row the merge moved to K > then the pull keeps it pending, on K', async () => {
    users = [closed, kept];
    storedRow = moved(claimStored(closed._id));

    await makeService().upsertFromAuthoritativePull(
      partnerRow(closed._id),
      'involve',
    );

    expect(last().conversion_status).toBe('pending');
    expect(String(last().user_id)).toBe(kept._id.toHexString());
  });

  // Review round 2 L-d (mutant ING4): a stored owner whose merge link cannot
  // be followed is no receipt (fail closed), never a match.
  it('a claim-attached row whose stored owner has a broken merge link > then no receipt for C (held)', async () => {
    const broken = {
      _id: new Types.ObjectId(),
      market: 'TH',
      merged_into_user_id: 'Somchai',
    } as Row;
    users = [neverMerged, broken];
    storedRow = claimStored(broken._id);

    await makeService().upsertFromAuthoritativePull(
      partnerRow(closed._id),
      'involve',
    );

    expect(last().conversion_status).toBe('quarantined');
  });

  it('a claim-attached row of ANOTHER member > then it is still no receipt for C (held, as before)', async () => {
    const other = { _id: new Types.ObjectId(), market: 'TH' } as Row;
    users = [closed, kept, other];
    storedRow = claimStored(other._id);

    await makeService().upsertFromAuthoritativePull(
      partnerRow(closed._id),
      'involve',
    );

    expect(last().conversion_status).toBe('quarantined');
  });

  const ACTIVATION = new Types.ObjectId().toHexString();
  const manualStored = (owner: Types.ObjectId) => ({
    conversion_id: 774336,
    source: 'involve',
    conversion_status: 'pending',
    offer_id: 10,
    merchant_id: 77,
    user_id: owner,
    aff_sub1: `user_id:${owner.toHexString()}`,
    activation_event_id: ACTIVATION,
    attribution_source: MANUAL_OFFER_ACTIVATION_SOURCE,
    catalog_offer_id: 501,
    catalog_offer_source: 'manual',
    catalog_max_cap: 100,
    catalog_currency: 'THB',
    catalog_policy_version: 1,
  });
  const manualPostback = (owner: Types.ObjectId) => ({
    offer_id: '10',
    transaction_id: 'tx-manual-4336',
    conversion_id: '774336',
    aff_sub: `user_id:${owner.toHexString()}`,
    aff_sub2: ACTIVATION,
    status: 'pending',
    payout: '50',
    sale_amount: '1000',
    currency: 'THB',
    datetime_conversion: '2026-10-01 00:00:00',
  });

  it('control, never merged: a manual-offer postback after its activation expired > then the stored receipt keeps it pending', async () => {
    users = [neverMerged];
    storedRow = manualStored(closed._id);

    await makeService().upsertFromPostback(manualPostback(closed._id));

    expect(last().conversion_status).toBe('pending');
  });

  it('moved: a manual-offer postback for an order the merge moved to K > then the stored receipt still counts, pending on K', async () => {
    users = [closed, kept];
    storedRow = moved(manualStored(closed._id));

    await makeService().upsertFromPostback(manualPostback(closed._id));

    expect(last().conversion_status).toBe('pending');
    expect(String(last().user_id)).toBe(kept._id.toHexString());
  });
});
