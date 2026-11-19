import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import { ReferralBonusPendingDigestService } from './referral-bonus-pending-digest.service';
import { MongoReferralDigestsAdapter } from './referral-digests.mongo.adapter';

/*
 * #3484 S2b: the daily ops digest of referral bonuses that have waited more than 45
 * days for the partner to mark the friend's purchase paid. A re-sync can settle a
 * bonus whose friend's purchase is Involve or has no source, so those are listed,
 * oldest first, with up to twenty payout keys. The rest are counted apart, because
 * no re-sync settles them under the current rule (M4).
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// 18:30 UTC is 01:30 on 29 Oct in Bangkok, and still 28 Oct in UTC.
const NOW = new Date('2026-10-28T18:30:00.000Z');
const CUTOFF = new Date(NOW.getTime() - 45 * DAY_MS);

const friendKey = (conversionId: number) =>
  `legacy:purchase:conversion:involve:default:${conversionId}`;
const bonusKey = (conversionId: number) =>
  `referral:bonus:v1:source:${friendKey(conversionId)}`;

function bonus(conversionId: number) {
  return {
    _id: `bonus-${conversionId}`,
    offer_name: REFERRAL_BONUS_OFFER_NAME,
    conversion_status: 'pending',
    referral_bonus_payout_key: bonusKey(conversionId),
    referral_bonus_source_conversion_id: conversionId,
  };
}

/** The friend's purchase. `source` is passed as it is stored, undefined included. */
function order(conversionId: number, source: string | null | undefined) {
  return {
    conversion_id: conversionId,
    legacy_point_payout_key: friendKey(conversionId),
    source,
    conversion_status: 'approved',
  };
}

/**
 * Only the bonus query carries the offer name, so it is answered with the stale
 * bonuses and every other read with the friend orders. Both are read with `lean`,
 * and the bonus query is also sorted.
 */
function build({
  bonuses = [],
  orders = [],
  dispatchStatus = 'sent',
  readError,
}: {
  bonuses?: Record<string, unknown>[];
  orders?: Record<string, unknown>[];
  dispatchStatus?: string;
  readError?: Error;
} = {}) {
  const find = jest.fn((filter: Record<string, unknown>) => {
    if (readError) throw readError;
    const rows = 'offer_name' in filter ? bonuses : orders;
    const query = {
      sort: () => query,
      lean: async () => rows,
    };
    return query;
  });
  const dispatch = jest.fn().mockResolvedValue({ status: dispatchStatus });
  const service = new ReferralBonusPendingDigestService(
    new MongoReferralDigestsAdapter(
      { find } as never,
      {} as never,
      {} as never,
    ),
    { dispatch } as never,
  );
  return { service, find, dispatch };
}

describe('ReferralBonusPendingDigestService (#3484 S2b)', () => {
  it('reads only pending referral bonuses that have waited more than 45 days', async () => {
    const { service, find } = build();

    await service.sweepAndAlert(NOW);

    expect(find.mock.calls[0]?.[0]).toEqual({
      offer_name: REFERRAL_BONUS_OFFER_NAME,
      conversion_status: 'pending',
      referral_bonus_payout_key: { $type: 'string' },
      datetime_conversion: { $lt: CUTOFF },
    });
  });

  it('sends nothing on a day with no bonus past 45 days', async () => {
    const { service, dispatch } = build();

    await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 0,
      status: 'noop',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('lists the bonuses a re-sync can settle, oldest first, for the Bangkok day', async () => {
    const { service, dispatch } = build({
      bonuses: [bonus(1), bonus(2)],
      orders: [order(1, 'involve'), order(2, undefined)],
    });

    await service.sweepAndAlert(NOW);

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.referral.bonus_pending_overdue',
      occurrenceId: 'referral-bonus-pending:2026-10-29',
      vars: {
        count: '2',
        resyncCount: '2',
        networks: 'involve: 1, no source: 1',
      },
      table: [[bonusKey(1)], [bonusKey(2)]],
      batchSize: 2,
    });
  });

  it('counts the bonuses a re-sync cannot settle apart, and keeps them out of the list', async () => {
    const { service, dispatch } = build({
      bonuses: [bonus(1), bonus(2)],
      orders: [order(1, 'involve'), order(2, 'accesstrade')],
    });

    await service.sweepAndAlert(NOW);

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        table: [[bonusKey(1)]],
        vars: {
          count: '2',
          resyncCount: '1',
          decisionCount: '1',
          networks: 'accesstrade: 1, involve: 1',
        },
      }),
    );
  });

  it('counts a bonus with no single friend order apart, and labels it as such', async () => {
    const { service, dispatch } = build({
      bonuses: [bonus(1), bonus(2)],
      orders: [order(1, 'involve')],
    });

    await service.sweepAndAlert(NOW);

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        table: [[bonusKey(1)]],
        vars: {
          count: '2',
          resyncCount: '1',
          unmatchedCount: '1',
          networks: 'involve: 1, No matching friend order: 1',
        },
      }),
    );
  });

  it('lists the oldest twenty re-syncable keys and says how many more there are, while the count covers all of them', async () => {
    const bonuses = Array.from({ length: 25 }, (_, index) => bonus(index + 1));
    const orders = bonuses.map((_, index) => order(index + 1, 'involve'));
    const { service, dispatch } = build({ bonuses, orders });

    await service.sweepAndAlert(NOW);

    const sent = dispatch.mock.calls[0]?.[0];
    expect(sent.table).toHaveLength(20);
    expect(sent.table[0]).toEqual([bonusKey(1)]);
    expect(sent.table[19]).toEqual([bonusKey(20)]);
    expect(sent.vars).toEqual({
      count: '25',
      resyncCount: '25',
      networks: 'involve: 25',
      overflowCount: '5',
    });
  });

  it('reports a dispatch that did not go out, without throwing', async () => {
    const { service } = build({
      bonuses: [bonus(1)],
      orders: [order(1, 'involve')],
      dispatchStatus: 'failed',
    });

    await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 0,
      status: 'failed',
    });
  });

  it('sends nothing and does not throw when the read fails', async () => {
    const { service, dispatch } = build({ readError: new Error('mongo down') });

    await expect(service.sweepAndAlert(NOW)).resolves.toEqual({
      listed: 0,
      status: 'failed',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });
});
