import { isConfirmedConversion } from 'src/common/confirmed-conversion';
import { canonicalConversionStatus } from 'src/common/conversion-status';
import { SYNTHETIC_PAYOUT_OFFER_NAMES } from 'src/withdraw/synthetic-payout-conversion';

import {
  adminPaidOnlyFactsProjection,
  labelAwaitingPartnerPayment,
} from './awaiting-partner-payment';

/*
 * #3107 follow-up 6: the admin marks an approved order that still waits for
 * the partner's payment under paid-only withdrawals. One rule with the
 * withdraw gate: stored approved and not `isConfirmedConversion`.
 */

const FROM = new Date('2026-11-09T17:00:00.000Z'); // 2026-11-10 00:00 Asia/Bangkok
const BEFORE = new Date('2026-11-01T03:00:00.000Z');
const AFTER = new Date('2026-11-20T03:00:00.000Z');

type Row = Record<string, unknown>;

/** A row as the admin pipeline returns it: the row fields plus its facts. */
function row(id: string, facts: Row): Row {
  return {
    _id: id,
    conversion_status: facts.conversion_status,
    payout: 40,
    payoutNew: 36,
    admin_paid_only: { ...facts },
  };
}

const involveApprovedAfter: Row = {
  conversion_status: 'approved',
  source: 'involve',
  offer_name: 'Shopee TH - CPS',
  datetime_conversion: BEFORE,
  partner_approved_at: AFTER,
};

/** Every fixture, with whether the admin must mark it. */
const CASES: Array<[string, Row, boolean]> = [
  ['waiting', involveApprovedAfter, true],
  ['no source, waiting', { ...involveApprovedAfter, source: undefined }, true],
  [
    'padded word, waiting',
    { ...involveApprovedAfter, conversion_status: ' Approved ' },
    true,
  ],
  [
    'no stamp, bought after',
    {
      conversion_status: 'approved',
      source: 'involve',
      datetime_conversion: AFTER,
    },
    true,
  ],
  ['paid at', { ...involveApprovedAfter, partner_paid_at: AFTER }, false],
  [
    'partner word paid',
    { ...involveApprovedAfter, partner_status: 'paid' },
    false,
  ],
  [
    'legacy stored paid',
    { ...involveApprovedAfter, conversion_status: 'paid' },
    false,
  ],
  [
    'stamp before',
    { ...involveApprovedAfter, partner_approved_at: BEFORE },
    false,
  ],
  [
    'no stamp, bought before',
    {
      conversion_status: 'approved',
      source: 'involve',
      datetime_conversion: BEFORE,
    },
    false,
  ],
  [
    'no time at all',
    { conversion_status: 'approved', source: 'involve' },
    false,
  ],
  [
    'accesstrade',
    {
      ...involveApprovedAfter,
      source: 'accesstrade',
      partner_status: 'success',
    },
    false,
  ],
  ['optimise', { ...involveApprovedAfter, source: 'optimise' }, false],
  ['impact', { ...involveApprovedAfter, source: 'impact' }, false],
  [
    'quest payout',
    { ...involveApprovedAfter, quest_synthetic_reward: true },
    false,
  ],
  [
    'referral payout',
    { ...involveApprovedAfter, offer_name: SYNTHETIC_PAYOUT_OFFER_NAMES[1] },
    false,
  ],
  ['pending', { ...involveApprovedAfter, conversion_status: 'pending' }, false],
  [
    'rejected',
    { ...involveApprovedAfter, conversion_status: 'rejected' },
    false,
  ],
  [
    'quarantined',
    { ...involveApprovedAfter, conversion_status: 'quarantined' },
    false,
  ],
];

function marks(cases: Array<[string, Row, boolean]>): Record<string, boolean> {
  const rows = cases.map(([id, facts]) => row(id, facts));
  labelAwaitingPartnerPayment(rows, FROM);
  return Object.fromEntries(
    rows.map((r) => [String(r._id), r.awaiting_partner_payment === true]),
  );
}

describe('awaiting partner payment (#3107 follow-up 6)', () => {
  it('labelAwaitingPartnerPayment > given each stored case > marks exactly the approved orders that wait for the partner payment', () => {
    expect(marks(CASES)).toEqual(
      Object.fromEntries(CASES.map(([id, , expected]) => [id, expected])),
    );
  });

  it('labelAwaitingPartnerPayment > for every case > the mark is stored approved and not isConfirmedConversion, the withdraw rule', () => {
    expect(marks(CASES)).toEqual(
      Object.fromEntries(
        CASES.map(([id, facts]) => [
          id,
          canonicalConversionStatus(facts.conversion_status) === 'approved' &&
            !isConfirmedConversion(facts, FROM),
        ]),
      ),
    );
  });

  it('labelAwaitingPartnerPayment > given a waiting order > keeps its stored status and amounts and adds only the mark', () => {
    const waiting = row('waiting', involveApprovedAfter);
    labelAwaitingPartnerPayment([waiting], FROM);
    expect(waiting).toEqual({
      _id: 'waiting',
      conversion_status: 'approved',
      payout: 40,
      payoutNew: 36,
      awaiting_partner_payment: true,
    });
  });

  it('labelAwaitingPartnerPayment > given any rows > no admin_paid_only fact is left on a row', () => {
    const rows = CASES.map(([id, facts]) => row(id, facts));
    labelAwaitingPartnerPayment(rows, FROM);
    expect(
      rows.filter((r) => 'admin_paid_only' in r).map((r) => r._id),
    ).toEqual([]);
  });

  it('labelAwaitingPartnerPayment > given a confirmed order > adds no field at all', () => {
    const paid = row('paid', {
      ...involveApprovedAfter,
      partner_paid_at: AFTER,
    });
    labelAwaitingPartnerPayment([paid], FROM);
    expect(paid).toEqual({
      _id: 'paid',
      conversion_status: 'approved',
      payout: 40,
      payoutNew: 36,
    });
  });

  it('labelAwaitingPartnerPayment > given a row without facts > leaves it as it is', () => {
    const bare: Row = { _id: 'bare', conversion_status: 'approved', payout: 1 };
    const nulled: Row = {
      _id: 'nulled',
      conversion_status: 'approved',
      admin_paid_only: null,
    };
    labelAwaitingPartnerPayment([bare, nulled], FROM);
    expect([bare, nulled]).toEqual([
      { _id: 'bare', conversion_status: 'approved', payout: 1 },
      { _id: 'nulled', conversion_status: 'approved' },
    ]);
  });

  it('adminPaidOnlyFactsProjection > projects the nine facts isConfirmedConversion reads under admin_paid_only', () => {
    expect(adminPaidOnlyFactsProjection()).toEqual({
      admin_paid_only: {
        conversion_status: '$conversion_status',
        source: '$source',
        offer_name: '$offer_name',
        quest_synthetic_reward: '$quest_synthetic_reward',
        datetime_conversion: '$datetime_conversion',
        partner_status: '$partner_status',
        partner_paid_at: '$partner_paid_at',
        partner_approved_at: '$partner_approved_at',
        partner_reversal_open_at: '$partner_reversal_open_at',
      },
    });
  });

  it('adminPaidOnlyFactsProjection > returns a fresh object on every call', () => {
    const first = adminPaidOnlyFactsProjection();
    const second = adminPaidOnlyFactsProjection();
    expect({
      sameOuter: first === second,
      sameInner: first.admin_paid_only === second.admin_paid_only,
    }).toEqual({ sameOuter: false, sameInner: false });
  });
});
