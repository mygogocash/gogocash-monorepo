import { REFERRAL_BONUS_OFFER_NAME } from 'src/withdraw/synthetic-payout-conversion';
import { ReferralBonusPendingDigestService } from './referral-bonus-pending-digest.service';

/*
 * #3484 S2b: the daily ops digest of referral bonuses that have waited more than
 * 45 days for the partner to mark the friend's purchase paid. It counts every such
 * bonus, groups them by the network of the friend's purchase, and lists up to
 * twenty payout keys, oldest first.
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

function order(conversionId: number, source = 'involve') {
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
    { find } as never,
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

  it('sends one digest for the Bangkok day, with the count, the networks and the payout keys', async () => {
    const { service, dispatch } = build({
      bonuses: [bonus(1), bonus(2), bonus(3)],
      orders: [order(1), order(2)],
    });

    await service.sweepAndAlert(NOW);

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.referral.bonus_pending_overdue',
      occurrenceId: 'referral-bonus-pending:2026-10-29',
      vars: {
        count: '3',
        networks: 'Involve Asia: 2, No matching friend order: 1',
      },
      table: [[bonusKey(1)], [bonusKey(2)], [bonusKey(3)]],
      batchSize: 3,
    });
  });

  it('lists the oldest twenty keys and says how many more there are, while the count and the networks cover all of them', async () => {
    const bonuses = Array.from({ length: 25 }, (_, index) => bonus(index + 1));
    const { service, dispatch } = build({ bonuses });

    await service.sweepAndAlert(NOW);

    const sent = dispatch.mock.calls[0]?.[0];
    expect(sent.table).toHaveLength(20);
    expect(sent.table[0]).toEqual([bonusKey(1)]);
    expect(sent.table[19]).toEqual([bonusKey(20)]);
    expect(sent.vars).toEqual({
      count: '25',
      networks: 'No matching friend order: 25',
      overflowCount: '5',
    });
  });

  it('reports a dispatch that did not go out, without throwing', async () => {
    const { service } = build({
      bonuses: [bonus(1)],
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
