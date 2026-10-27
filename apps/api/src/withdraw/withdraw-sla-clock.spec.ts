import { createConnection, Types } from 'mongoose';

import { Withdraw, WithdrawSchema } from './schemas/withdraw.schema';
import {
  withdrawSlaPausedBankDays,
  withdrawSlaPauseFields,
} from './withdraw-sla-clock';

/** Mon 7 Sep 2026, 10:00 Bangkok: the member is asked for bank details. */
const ASKED = new Date('2026-09-07T03:00:00.000Z');
/** Thu 10 Sep 2026, 10:00 Bangkok: the fix arrives. Tue, Wed, Thu are 3 bank days. */
const FIXED = new Date('2026-09-10T03:00:00.000Z');

describe('withdrawSlaPauseFields (#3113)', () => {
  it('given pending -> awaiting_payout_details > then starts the pause and adds no days', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'pending',
        nextStatus: 'awaiting_payout_details',
        row: {},
        now: FIXED,
      }),
    ).toEqual({ sla_paused_at: FIXED });
  });

  it('given a second ask on a waiting row > then keeps the first pause date', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'awaiting_payout_details',
        row: { sla_paused_at: ASKED },
        now: FIXED,
      }),
    ).toEqual({});
  });

  it('given the member fixes the details > then ends the pause and adds its bank days', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'pending',
        row: { sla_paused_at: ASKED },
        now: FIXED,
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 3 });
  });

  it('given a second pause > then adds its bank days to the first', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'pending',
        row: {
          sla_paused_at: new Date('2026-09-11T03:00:00.000Z'),
          sla_paused_bank_days: 2,
        },
        now: new Date('2026-09-15T03:00:00.000Z'),
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 4 });
  });

  it('given a row that began waiting before #3113 > then counts from its ask', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'pending',
        row: { payout_correction_requested_at: ASKED },
        now: FIXED,
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 3 });
  });

  it('given no stored date > then ends the pause with no days', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'pending',
        row: {},
        now: FIXED,
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 0 });
  });

  it('given a waiting row is rejected > then ends the pause and adds its bank days', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'rejected',
        row: { sla_paused_at: ASKED },
        now: FIXED,
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 3 });
  });

  it.each([
    ['pending', 'approved'],
    ['pending', 'rejected'],
    ['approved', 'returned'],
    ['pending', 'pending'],
    [undefined, 'pending'],
  ])(
    'given %s -> %s > then changes no SLA field',
    (previousStatus, nextStatus) => {
      expect(
        withdrawSlaPauseFields({
          previousStatus,
          nextStatus,
          row: {},
          now: FIXED,
        }),
      ).toEqual({});
    },
  );

  it('given unreadable stored values > then does not throw and counts no pause', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'pending',
        row: {
          sla_paused_at: 'not a date',
          sla_paused_bank_days: -4,
          payout_correction_requested_at: 'nope',
        },
        now: FIXED,
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 0 });
  });

  it('given a NaN stored count > then keeps the wait it can still read', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'pending',
        row: { sla_paused_at: ASKED, sla_paused_bank_days: Number.NaN },
        now: FIXED,
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 3 });
  });

  it('given a wait that begins and ends on one Bangkok day > then adds nothing', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'pending',
        row: { sla_paused_at: new Date('2026-09-10T01:00:00.000Z') },
        now: new Date('2026-09-10T09:00:00.000Z'),
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 0 });
  });

  it('given a wait that crosses Bangkok midnight > then counts the Bangkok date', () => {
    // Both instants share one UTC date, so a UTC count would give 0.
    expect(
      withdrawSlaPauseFields({
        previousStatus: 'awaiting_payout_details',
        nextStatus: 'pending',
        row: { sla_paused_at: new Date('2026-09-07T16:30:00.000Z') },
        now: new Date('2026-09-07T17:30:00.000Z'),
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 1 });
  });

  it('given padded or mixed-case statuses > then reads them as the canonical ones', () => {
    expect(
      withdrawSlaPauseFields({
        previousStatus: ' Awaiting_Payout_Details ',
        nextStatus: 'PENDING',
        row: { sla_paused_at: ASKED },
        now: FIXED,
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 3 });
  });

  it('given a hydrated Mongoose document > then reads its fields and ends the pause', () => {
    const WithdrawModel = createConnection().model(
      Withdraw.name,
      WithdrawSchema,
    );
    const document = WithdrawModel.hydrate({
      _id: new Types.ObjectId(),
      status: 'awaiting_payout_details',
      sla_paused_at: ASKED,
      sla_paused_bank_days: 2,
    });

    expect(
      withdrawSlaPauseFields({
        previousStatus: document.status,
        nextStatus: 'pending',
        row: document,
        now: FIXED,
      }),
    ).toEqual({ sla_paused_at: null, sla_paused_bank_days: 5 });
  });

  it('given the schema > then declares both pause fields so their writes are kept', () => {
    expect(WithdrawSchema.path('sla_paused_at')?.instance).toBe('Date');
    expect(WithdrawSchema.path('sla_paused_bank_days')?.instance).toBe(
      'Number',
    );
  });
});

describe('withdrawSlaPausedBankDays (#3113)', () => {
  it('given a stored count > then uses it in whole days ahead of the old timestamps', () => {
    expect(withdrawSlaPausedBankDays({ sla_paused_bank_days: 3 })).toBe(3);
    expect(withdrawSlaPausedBankDays({ sla_paused_bank_days: 2.9 })).toBe(2);
    expect(
      withdrawSlaPausedBankDays({
        sla_paused_bank_days: 0,
        payout_correction_requested_at: ASKED,
        payout_correction_corrected_at: FIXED,
      }),
    ).toBe(0);
  });

  it('given no stored count > then reads the last ask and fix', () => {
    expect(
      withdrawSlaPausedBankDays({
        payout_correction_requested_at: ASKED,
        payout_correction_corrected_at: FIXED,
      }),
    ).toBe(3);
  });

  it('given the same two dates as ISO strings > then reads the same wait', () => {
    expect(
      withdrawSlaPausedBankDays({
        payout_correction_requested_at: ASKED.toISOString(),
        payout_correction_corrected_at: FIXED.toISOString(),
      }),
    ).toBe(3);
  });

  it('given a fix dated before the latest ask > then counts nothing', () => {
    expect(
      withdrawSlaPausedBankDays({
        payout_correction_requested_at: FIXED,
        payout_correction_corrected_at: ASKED,
      }),
    ).toBe(0);
  });

  it.each([
    ['no fields at all', {}],
    ['a negative count', { sla_paused_bank_days: -1 }],
    [
      'an unreadable count and ask',
      {
        sla_paused_bank_days: 'x',
        payout_correction_requested_at: 'bad',
        payout_correction_corrected_at: FIXED,
      },
    ],
  ])('given %s > then counts nothing and does not throw', (_label, row) => {
    expect(withdrawSlaPausedBankDays(row)).toBe(0);
  });
});
