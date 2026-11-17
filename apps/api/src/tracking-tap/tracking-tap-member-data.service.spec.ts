import { Types } from 'mongoose';

import { TrackingTapMemberDataService } from './tracking-tap-member-data.service';

const USER = '64b000000000000000000001';
const TAPPED = new Date('2026-09-26T10:00:00.000Z');

function makeService(rows: Record<string, unknown>[] = [], deleted = 0) {
  // The port answers oldest first and the count it deleted, as the adapter's
  // contract says: the sort and the missing count are the adapter's.
  const tapPort = {
    listForMember: jest.fn().mockResolvedValue(rows),
    deleteAllForMember: jest.fn().mockResolvedValue(deleted),
  };
  const service = new TrackingTapMemberDataService(tapPort as never);
  return { service, tapPort };
}

const storedFailure = () => ({
  _id: new Types.ObjectId(),
  user_id: new Types.ObjectId(USER),
  occurred_at: TAPPED,
  flow: 'affiliate_tracking_link',
  partner: 'involve',
  offer_id: 5031,
  merchant_id: 12,
  shop_id: 'shop-1',
  countries: ['TH'],
  result: 'failure',
  failure_code: 'OFFER_NOT_AVAILABLE',
  http_status: 400,
  upstream_status: 503,
  latency_ms: 42,
  client_platform: 'android',
  client_version: '1.0.10',
  // A column added later must not ride along into an export by default.
  some_future_internal_field: 'must-not-export',
});

describe('TrackingTapMemberDataService.gatherForUser (PDPA export, #2873)', () => {
  it("reads the member's taps by ObjectId, in the order the port answers them", async () => {
    const { service, tapPort } = makeService([
      { ...storedFailure(), flow: 'involve_xtra_click' },
      storedFailure(),
    ]);
    await service.gatherForUser(USER);
    expect(tapPort.listForMember).toHaveBeenCalledWith(
      new Types.ObjectId(USER),
    );
    const { trackingTaps } = await service.gatherForUser(USER);
    expect(trackingTaps.map((row) => row.flow)).toEqual([
      'involve_xtra_click',
      'affiliate_tracking_link',
    ]);
  });

  it('exports the allowlisted tap fields only', async () => {
    const { service } = makeService([
      storedFailure(),
      {
        user_id: new Types.ObjectId(USER),
        occurred_at: TAPPED,
        flow: 'involve_xtra_click',
        partner: 'involve',
        result: 'success',
      },
    ]);

    await expect(service.gatherForUser(USER)).resolves.toEqual({
      trackingTaps: [
        {
          occurredAt: TAPPED,
          flow: 'affiliate_tracking_link',
          partner: 'involve',
          offerId: 5031,
          merchantId: 12,
          shopId: 'shop-1',
          countries: ['TH'],
          result: 'failure',
          failureCode: 'OFFER_NOT_AVAILABLE',
          httpStatus: 400,
          upstreamStatus: 503,
          latencyMs: 42,
          clientPlatform: 'android',
          clientVersion: '1.0.10',
        },
        {
          occurredAt: TAPPED,
          flow: 'involve_xtra_click',
          partner: 'involve',
          result: 'success',
        },
      ],
    });
  });

  it('never exports the row id, the member id or an unknown column', async () => {
    const { service } = makeService([storedFailure()]);
    const [row] = (await service.gatherForUser(USER)).trackingTaps;
    expect(row).not.toHaveProperty('_id');
    expect(row).not.toHaveProperty('user_id');
    expect(row).not.toHaveProperty('some_future_internal_field');
  });

  it('given a malformed member id > then it returns nothing without a query', async () => {
    const { service, tapPort } = makeService();
    await expect(service.gatherForUser('not-an-id')).resolves.toEqual({
      trackingTaps: [],
    });
    expect(tapPort.listForMember).not.toHaveBeenCalled();
  });
});

describe('TrackingTapMemberDataService.purgeForUser (account erasure, #2873)', () => {
  it('deletes every tap row of the member by user_id', async () => {
    const { service, tapPort } = makeService([], 4);
    const userId = new Types.ObjectId(USER);
    await expect(service.purgeForUser(userId)).resolves.toEqual({ taps: 4 });
    expect(tapPort.deleteAllForMember).toHaveBeenCalledWith(userId);
  });

  it('given a store failure > then it propagates so erasure retries next run', async () => {
    const { service, tapPort } = makeService();
    tapPort.deleteAllForMember.mockRejectedValueOnce(new Error('mongo down'));
    await expect(
      service.purgeForUser(new Types.ObjectId(USER)),
    ).rejects.toThrow('mongo down');
  });
});
