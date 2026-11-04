import { ForbiddenException } from '@nestjs/common';

import { HQ_ACCESS, type AdminGeoAccess } from '../scope/admin-geo-scope';
import { ReferralsService } from './referrals.service';

/*
 * The payout ledger: every referral bonus the programme has recorded, with where each
 * one stands (paid, waiting for the partner, or voided), #3484 S2b.
 *
 * This is the only surface on the money the referral programme spends. Until it
 * exists nobody — support, finance, or an engineer — can answer "who was paid
 * this, and why" (#2605). The engine is still gated off, so in production this
 * list starts empty and stays empty until the switch is thrown; that is the
 * point of building it first.
 */

const TH_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['TH'] },
  countrySet: ['TH'],
};

const VN_ACCESS: AdminGeoAccess = {
  scope: { kind: 'country', countryCodes: ['VN'] },
  countrySet: ['VN'],
};

const INVITER = '507f1f77bcf86cd799439011';
const FRIEND = '507f1f77bcf86cd799439021';

function chain(result: unknown) {
  const query = {
    exec: jest.fn().mockResolvedValue(result),
    lean: jest.fn(),
    limit: jest.fn(),
    select: jest.fn(),
    skip: jest.fn(),
    sort: jest.fn(),
  };
  for (const key of ['lean', 'limit', 'select', 'skip', 'sort'] as const) {
    query[key].mockReturnValue(query);
  }
  return query;
}

function makeService({
  payouts = [],
  users = [],
  total = 0,
  bonusRows = [],
}: {
  payouts?: Record<string, unknown>[];
  users?: Record<string, unknown>[];
  total?: number;
  /** The bonus conversion rows behind the payouts (#3484 S2b). */
  bonusRows?: Record<string, unknown>[];
} = {}) {
  const payoutFind: jest.Mock = jest.fn(() => chain(payouts));
  const payoutCount: jest.Mock = jest.fn(() => chain(total));
  const userFind: jest.Mock = jest.fn(() => chain(users));
  const conversionFind: jest.Mock = jest.fn(() => chain(bonusRows));
  const service = new ReferralsService(
    { find: userFind } as never,
    { find: payoutFind, countDocuments: payoutCount } as never,
    {
      rewardSettings: jest
        .fn()
        .mockResolvedValue({ inviter_max_conversions: 10 }),
    } as never,
    undefined,
    undefined,
    undefined,
    undefined,
    { find: conversionFind } as never,
  );
  return { service, payoutFind, payoutCount, userFind, conversionFind };
}

const ROW = {
  _id: 'p1',
  bonus_amount: 32,
  createdAt: new Date('2026-09-09T00:00:00.000Z'),
  referee_id: FRIEND,
  referrer_id: INVITER,
  source_conversion_id: 4419023,
};

describe('the referral payout ledger', () => {
  it('gives one row per bonus paid, with both names resolved', async () => {
    const { service } = makeService({
      payouts: [ROW],
      total: 1,
      users: [
        { _id: INVITER, username: 'charlie_lee_3' },
        { _id: FRIEND, username: 'alice_smith_1' },
      ],
    });

    const result = await service.listPayouts({}, HQ_ACCESS);

    expect(result.data).toEqual([
      expect.objectContaining({
        bonus: 32,
        conversion_id: 4419023,
        friend: { _id: FRIEND, username: 'alice_smith_1' },
        inviter: { _id: INVITER, username: 'charlie_lee_3' },
      }),
    ]);
    expect(result.meta.total).toBe(1);
  });

  /*
   * Newest first. A ledger read top-down is read for "what just happened", and
   * an operator checking a payment they were told about a minute ago should not
   * have to page to the end.
   */
  it('asks for the newest payment first', async () => {
    const { service, payoutFind } = makeService();

    await service.listPayouts({}, HQ_ACCESS);

    expect(payoutFind.mock.results[0]?.value.sort).toHaveBeenCalledWith({
      createdAt: -1,
    });
  });

  /*
   * One search box, two kinds of value. Support is handed either an order
   * number or a user id and should not have to know which box it belongs in.
   */
  it('reads a number in the search box as a conversion id', async () => {
    const { service, payoutFind } = makeService();

    await service.listPayouts({ search: '4419023' }, HQ_ACCESS);

    expect(payoutFind.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ source_conversion_id: 4419023 }),
    );
  });

  it('reads a user id in the search box as either side of the payment', async () => {
    const { service, payoutFind } = makeService();

    await service.listPayouts({ search: INVITER }, HQ_ACCESS);

    const filter = payoutFind.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(JSON.stringify(filter.$or)).toContain(INVITER);
    expect(JSON.stringify(filter.$or)).toContain('referee_id');
    expect(JSON.stringify(filter.$or)).toContain('referrer_id');
  });

  /*
   * Junk in the box must find nothing, not everything. Ignoring a filter it
   * cannot parse would answer a narrow question with the whole ledger, and the
   * operator would read that as "these are the matches".
   */
  it('finds nothing for a search that is neither an id nor a number', async () => {
    const { service, payoutFind } = makeService({ payouts: [ROW], total: 1 });

    const result = await service.listPayouts({ search: 'charlie' }, HQ_ACCESS);

    expect(result.data).toEqual([]);
    expect(result.meta.total).toBe(0);
    expect(payoutFind).not.toHaveBeenCalled();
  });

  it('narrows to a date range when one is given, by the day a paid bonus was paid and the day any other was minted', async () => {
    const { service, payoutFind } = makeService();

    await service.listPayouts(
      { from: '2026-09-01', to: '2026-09-30' },
      HQ_ACCESS,
    );

    const filter = payoutFind.mock.calls[0]?.[0] as {
      $and: {
        $or: [
          { paid_at: { $gte?: Date; $lte?: Date } },
          { paid_at: null; createdAt: { $gte?: Date; $lte?: Date } },
        ];
      }[];
    };
    const paid = filter.$and[0]?.$or[0]?.paid_at;
    const minted = filter.$and[0]?.$or[1]?.createdAt;
    expect(paid?.$gte).toEqual(new Date('2026-09-01T00:00:00.000Z'));
    expect(minted?.$gte).toEqual(new Date('2026-09-01T00:00:00.000Z'));
    // The whole of the closing day, not midnight at its start: a range typed as
    // 1st to 30th that dropped the 30th would quietly under-report a month.
    expect(paid?.$lte).toEqual(new Date('2026-09-30T23:59:59.999Z'));
    expect(minted?.$lte).toEqual(new Date('2026-09-30T23:59:59.999Z'));
  });

  /*
   * A payout row records an amount and no country. Until it does, there is no
   * honest way to scope this list per row, so the screen is limited to admins
   * who can see Thailand — the one market paying today.
   */
  it('lets a Thailand admin read it', async () => {
    const { service } = makeService();

    await expect(service.listPayouts({}, TH_ACCESS)).resolves.toBeDefined();
  });

  it('refuses an admin who cannot see Thailand', async () => {
    const { service } = makeService();

    await expect(service.listPayouts({}, VN_ACCESS)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  /*
   * An export asks for far more than a page. The ceiling is here rather than in
   * the browser so a hand-written query cannot ask for the whole table at once.
   */
  it('caps how much one request can ask for', async () => {
    const { service, payoutFind } = makeService();

    await service.listPayouts({ limit: '999999' }, HQ_ACCESS);

    expect(payoutFind.mock.results[0]?.value.limit).toHaveBeenCalledWith(1000);
  });
});

/*
 * #3484 S2b: a payout shows the state of its bonus row. A bonus still waiting for
 * the partner is pending and has no paid date. A promoted bonus is paid from its
 * settlement, not from its mint. A voided one is voided.
 */
/*
 * #3484 S2b (M1, M3, L1): the ledger windows a paid bonus by when it was paid, reads
 * bonus rows only by a string key, and refuses to say whether a payout was paid when
 * the Conversion model is missing, rather than reading it as paid.
 */
describe('the referral payout ledger > the paid date, the bonus-row key and the model (#3484 S2b)', () => {
  const FROM = new Date('2026-12-01T00:00:00.000Z');
  const TO = new Date('2026-12-31T23:59:59.999Z');

  it('windows a paid bonus by when it was paid, and a waiting or voided one by when it was minted', async () => {
    const { service, payoutFind } = makeService();

    await service.listPayouts(
      { from: '2026-12-01', to: '2026-12-31' },
      HQ_ACCESS,
    );

    const filter = payoutFind.mock.calls[0]?.[0] as Record<string, unknown>;
    expect(filter.$and).toEqual([
      {
        $or: [
          { paid_at: { $gte: FROM, $lte: TO } },
          { paid_at: null, createdAt: { $gte: FROM, $lte: TO } },
        ],
      },
    ]);
  });

  it('reads the bonus rows by their payout keys, and only where the key is a string', async () => {
    const { service, conversionFind } = makeService({
      payouts: [{ ...ROW, idempotency_key: 'k-1' }],
    });

    await service.listPayouts({}, HQ_ACCESS);

    expect(conversionFind.mock.calls[0]?.[0]).toEqual({
      referral_bonus_payout_key: { $in: ['k-1'], $type: 'string' },
    });
  });

  it('refuses to say whether a payout was paid without the Conversion model, rather than reading it as paid', async () => {
    const service = new ReferralsService(
      { find: jest.fn(() => chain([])) } as never,
      {
        find: jest.fn(() => chain([{ ...ROW, idempotency_key: 'k-1' }])),
        countDocuments: jest.fn(() => chain(1)),
      } as never,
      {
        rewardSettings: jest
          .fn()
          .mockResolvedValue({ inviter_max_conversions: 10 }),
      } as never,
    );

    await expect(service.listPayouts({}, HQ_ACCESS)).rejects.toThrow(
      /Conversion model/,
    );
  });
});

describe('the referral payout ledger > given bonuses in each state > then each payout says where it stands (#3484 S2b)', () => {
  const PENDING_KEY = 'referral:bonus:v1:source:pending';
  const PAID_KEY = 'referral:bonus:v1:source:paid';
  const VOIDED_KEY = 'referral:bonus:v1:source:voided';
  const SETTLED = new Date('2026-10-30T02:00:00.000Z');

  const payoutFor = (key: string, over: Record<string, unknown> = {}) => ({
    ...ROW,
    _id: key,
    idempotency_key: key,
    ...over,
  });

  it('reads a bonus still waiting for the partner as pending, with no paid date', async () => {
    const { service } = makeService({
      payouts: [payoutFor(PENDING_KEY)],
      total: 1,
      bonusRows: [
        {
          referral_bonus_payout_key: PENDING_KEY,
          conversion_status: 'pending',
        },
      ],
    });

    const [row] = (await service.listPayouts({}, HQ_ACCESS)).data;

    expect(row).toMatchObject({ state: 'pending', paid_at: null });
  });

  it('dates a promoted bonus from its settlement, not from the mint', async () => {
    const { service } = makeService({
      payouts: [payoutFor(PAID_KEY)],
      total: 1,
      bonusRows: [
        {
          referral_bonus_payout_key: PAID_KEY,
          conversion_status: 'approved',
          referral_bonus_settled_at: SETTLED,
        },
      ],
    });

    const [row] = (await service.listPayouts({}, HQ_ACCESS)).data;

    expect(row).toMatchObject({ state: 'paid', paid_at: SETTLED });
  });

  it('reads a voided bonus as voided, with no paid date', async () => {
    const { service } = makeService({
      payouts: [payoutFor(VOIDED_KEY, { voided_at: SETTLED })],
      total: 1,
      bonusRows: [
        {
          referral_bonus_payout_key: VOIDED_KEY,
          conversion_status: 'rejected',
          referral_bonus_void_reason: 'source_rejected',
        },
      ],
    });

    const [row] = (await service.listPayouts({}, HQ_ACCESS)).data;

    expect(row).toMatchObject({ state: 'voided', paid_at: null });
  });

  it('dates a bonus minted approved before the cut-over from its mint', async () => {
    const { service } = makeService({
      payouts: [payoutFor(PAID_KEY)],
      total: 1,
      bonusRows: [
        { referral_bonus_payout_key: PAID_KEY, conversion_status: 'approved' },
      ],
    });

    const [row] = (await service.listPayouts({}, HQ_ACCESS)).data;

    expect(row).toMatchObject({ state: 'paid', paid_at: ROW.createdAt });
  });
});
