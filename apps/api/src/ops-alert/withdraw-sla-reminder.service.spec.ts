import { ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES } from '@gogocash/contracts';
import { Types } from 'mongoose';

import { WITHDRAW_KNOWN_STATUSES } from 'src/withdraw/withdraw-status';

import { captureEveryLog } from 'src/test-support/capture-every-log';

import { MongoAlertDigestsAdapter } from './alert-digests.mongo.adapter';
import { WithdrawSlaReminderService } from './withdraw-sla-reminder.service';

describe('WithdrawSlaReminderService', () => {
  function build(
    rows: Record<string, unknown>[],
    companions: Record<string, unknown>[] = [],
    dispatchImpl?: (input: { occurrenceId: string }) => { status: string },
  ) {
    // #4809: the parent read as Mongo answers it. `mycashback_voided_at: null`
    // matches null and a missing field, so a row whose own void stamp is set
    // is left out; a read without the clause gets every row. Any other void
    // value throws, so a changed filter cannot pass unnoticed.
    const parentsFor = (filter: Record<string, unknown>) => {
      if (!('mycashback_voided_at' in filter)) return rows;
      if (filter.mycashback_voided_at !== null) {
        throw new Error('unrouted parent void clause');
      }
      return rows.filter((parent) => parent.mycashback_voided_at == null);
    };
    // #4809: the companion read as Mongo answers it. `mycashback_voided_at:
    // null` matches null and a missing field, so a voided half is left out; a
    // read without the clause gets every half. Any other key or void value
    // throws, so a changed filter cannot pass unnoticed.
    const routed = new Set(['parent_withdraw_id', 'mycashback_voided_at']);
    const halvesFor = (filter: Record<string, unknown>) => {
      const extra = Object.keys(filter).filter((key) => !routed.has(key));
      if (extra.length > 0) {
        throw new Error(`unrouted companion filter: ${extra.join(',')}`);
      }
      if (!('mycashback_voided_at' in filter)) return companions;
      if (filter.mycashback_voided_at !== null) {
        throw new Error('unrouted void clause');
      }
      return companions.filter((half) => half.mycashback_voided_at == null);
    };
    const find = jest
      .fn()
      .mockImplementation((filter: Record<string, unknown>) => {
        if (filter.parent_withdraw_id) {
          return { lean: jest.fn().mockResolvedValue(halvesFor(filter)) };
        }
        const lean = jest.fn().mockResolvedValue(parentsFor(filter));
        const limit = jest.fn().mockReturnValue({ lean });
        return { sort: jest.fn().mockReturnValue({ limit }) };
      });
    const dispatch = jest.fn().mockImplementation((input) => {
      if (dispatchImpl) return Promise.resolve(dispatchImpl(input));
      return Promise.resolve({ status: 'sent' });
    });
    const service = new WithdrawSlaReminderService(
      new MongoAlertDigestsAdapter(
        {} as never,
        {} as never,
        { find } as never,
        {} as never,
      ),
      { dispatch } as never,
    );
    return { service, find, dispatch };
  }

  function row(overrides: Record<string, unknown> = {}) {
    return {
      _id: '6a9cf37806b605463f5437b1',
      user_id: '695b433ae1e210338c1d2c38',
      status: 'pending',
      method: 'bank_transfer',
      currency: 'THB',
      amount_total: 264,
      withdraw_fee_final: 20,
      createdAt: new Date('2026-09-06T05:00:40.000Z'),
      ...overrides,
    };
  }

  it('reads pending bank transfers that are not MyCashback companions', async () => {
    const { service, find } = build([]);
    await service.sweepAndAlert(new Date('2026-09-07T23:00:00.000Z'));

    expect(find.mock.calls[0][0]).toEqual({
      // #3113: a row waiting for the member's bank details is paused.
      status: 'pending',
      method: 'bank_transfer',
      $or: [
        { parent_withdraw_id: { $exists: false } },
        { parent_withdraw_id: null },
      ],
      // #4809: a row whose own void stamp is set is never paged.
      mycashback_voided_at: null,
    });
  });

  it('sends nothing when the queue is empty', async () => {
    const { service, dispatch } = build([]);
    await expect(
      service.sweepAndAlert(new Date('2026-09-07T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 0, status: 'noop' });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('does not email a request that is still inside two bank-open days', async () => {
    const { service, dispatch } = build([row()]);
    // Monday 06:00 Bangkok after a Sunday request — only 1 working day.
    await expect(
      service.sweepAndAlert(new Date('2026-09-06T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 0, status: 'noop' });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('emails a nearly-due request with transfer amount, due date, and that row id', async () => {
    const { service, dispatch } = build(
      [row()],
      [
        {
          parent_withdraw_id: '6a9cf37806b605463f5437b1',
          amount_total: 83.19,
          status: 'pending',
        },
      ],
    );

    await expect(
      service.sweepAndAlert(new Date('2026-09-07T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 1, status: 'sent' });

    expect(dispatch).toHaveBeenCalledTimes(1);
    const input = dispatch.mock.calls[0][0];
    expect(input.event).toBe('ops.withdrawal.sla_due');
    expect(input.occurrenceId).toBe('6a9cf37806b605463f5437b1');
    expect(input.vars).toEqual({
      amount: '327.19',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '09-09-2026',
      count: '2 of 3',
    });
    expect(JSON.stringify(input.vars)).not.toMatch(/account/i);
  });

  it('keeps going after one send fails so one outage cannot hide the rest of the queue', async () => {
    const { service, dispatch } = build(
      [
        row({ _id: 'aaaaaaaaaaaaaaaaaaaaaaaa' }),
        row({
          _id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
          createdAt: new Date('2026-09-06T05:01:00.000Z'),
        }),
      ],
      [],
      (input) =>
        input.occurrenceId === 'aaaaaaaaaaaaaaaaaaaaaaaa'
          ? { status: 'failed' }
          : { status: 'sent' },
    );

    await expect(
      service.sweepAndAlert(new Date('2026-09-07T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 1, status: 'sent' });
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it('treats a duplicate as already announced, not as a new send', async () => {
    const { service } = build([row()], [], () => ({
      status: 'skipped_duplicate',
    }));
    await expect(
      service.sweepAndAlert(new Date('2026-09-07T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 0, status: 'skipped' });
  });

  // #3106 (founder approval 2026-10-21): the amount mirrors the admin paste
  // amount, so every leg is cut to 2 decimals, never rounded.
  it('prints the transfer amount with every leg cut, never rounded up', async () => {
    const { service, dispatch } = build(
      [row({ amount_total: 264.557 })],
      [
        {
          parent_withdraw_id: '6a9cf37806b605463f5437b1',
          amount_total: 83.199,
          status: 'pending',
        },
        {
          parent_withdraw_id: '6a9cf37806b605463f5437b1',
          amount_total: 0.009,
          status: 'pending',
        },
      ],
    );

    await service.sweepAndAlert(new Date('2026-09-07T23:00:00.000Z'));

    expect(dispatch.mock.calls[0][0].vars.amount).toBe('327.74');
  });

  it('keeps the fee on the same 2dp arithmetic as the admin amount cell', async () => {
    const { service, dispatch } = build([
      row({ amount_total: 100, withdraw_fee_final: 20.004 }),
    ]);

    await service.sweepAndAlert(new Date('2026-09-07T23:00:00.000Z'));

    expect(dispatch.mock.calls[0][0].vars.amount).toBe('80.00');
  });

  // #3113: the clock pauses while the member owes us bank details.
  it("given a row waiting for the member's bank details > then sends no email, however old", async () => {
    const { service, dispatch } = build([
      row({ status: 'awaiting_payout_details' }),
    ]);

    await expect(
      service.sweepAndAlert(new Date('2026-09-14T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 0, status: 'noop' });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given a row whose clock moved > then does not email inside its moved window', async () => {
    const { service, dispatch } = build([row({ sla_paused_bank_days: 3 })]);

    await expect(
      service.sweepAndAlert(new Date('2026-09-09T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 0, status: 'noop' });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('given a row whose clock moved > then emails the day-2 reminder with the moved due date', async () => {
    const { service, dispatch } = build([row({ sla_paused_bank_days: 3 })]);

    await expect(
      service.sweepAndAlert(new Date('2026-09-10T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 1, status: 'sent' });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0]).toMatchObject({
      event: 'ops.withdrawal.sla_due',
      occurrenceId: '6a9cf37806b605463f5437b1',
    });
    expect(dispatch.mock.calls[0][0].vars).toEqual({
      amount: '244.00',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '14-09-2026',
      count: '2 of 3',
      pausedDays: '3 working days',
    });
  });

  it('given a row whose clock moved past its due date > then emails the overdue alert, not the day-2 one', async () => {
    const { service, dispatch } = build([row({ sla_paused_bank_days: 3 })]);

    await expect(
      service.sweepAndAlert(new Date('2026-09-14T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 1, status: 'sent' });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].event).toBe('ops.withdrawal.sla_overdue');
    expect(dispatch.mock.calls[0][0].vars).toEqual({
      amount: '244.00',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '14-09-2026',
      count: '4 of 3',
      pausedDays: '3 working days',
    });
  });

  it('given an unpaused row past its due date > then emails the overdue alert once, not the day-2 one', async () => {
    const { service, dispatch } = build([row()]);

    await expect(
      service.sweepAndAlert(new Date('2026-09-09T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 1, status: 'sent' });
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0]).toMatchObject({
      event: 'ops.withdrawal.sla_overdue',
      occurrenceId: '6a9cf37806b605463f5437b1',
    });
    expect(dispatch.mock.calls[0][0].vars).toEqual({
      amount: '244.00',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '09-09-2026',
      count: '4 of 3',
    });
    expect(dispatch.mock.calls[0][0].vars).not.toHaveProperty('pausedDays');
  });

  it('given a row on its due date > then still emails the day-2 reminder', async () => {
    const { service, dispatch } = build([row()]);

    await expect(
      service.sweepAndAlert(new Date('2026-09-08T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 1, status: 'sent' });
    expect(dispatch.mock.calls[0][0].event).toBe('ops.withdrawal.sla_due');
    expect(dispatch.mock.calls[0][0].vars).toEqual({
      amount: '244.00',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '09-09-2026',
      count: '3 of 3',
    });
  });

  it('given a row fixed before #3113 > then reads its last wait from its timestamps', async () => {
    const { service, dispatch } = build([
      row({
        payout_correction_requested_at: new Date('2026-09-07T03:00:00.000Z'),
        payout_correction_corrected_at: new Date('2026-09-10T03:00:00.000Z'),
      }),
    ]);

    await expect(
      service.sweepAndAlert(new Date('2026-09-10T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 1, status: 'sent' });
    expect(dispatch.mock.calls[0][0].event).toBe('ops.withdrawal.sla_due');
    expect(dispatch.mock.calls[0][0].vars).toEqual({
      amount: '244.00',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '14-09-2026',
      count: '2 of 3',
      pausedDays: '3 working days',
    });
  });

  it('given two rows in one sweep > then each gets its own email', async () => {
    const { service, dispatch, find } = build([
      row(),
      row({
        _id: 'bbbbbbbbbbbbbbbbbbbbbbbb',
        createdAt: new Date('2026-09-08T03:00:00.000Z'),
      }),
    ]);

    await expect(
      service.sweepAndAlert(new Date('2026-09-09T23:00:00.000Z')),
    ).resolves.toEqual({ alerted: 2, status: 'sent' });
    expect(find.mock.calls[1][0]).toEqual({
      parent_withdraw_id: {
        // The rows here carry text `_id`s. The port crosses an id as text, and
        // the adapter sends the ObjectId it spells, which is what the service
        // sent when it passed the `_id`s it had read from the store.
        $in: [
          new Types.ObjectId('6a9cf37806b605463f5437b1'),
          new Types.ObjectId('bbbbbbbbbbbbbbbbbbbbbbbb'),
        ],
      },
      mycashback_voided_at: null,
    });
    expect(dispatch.mock.calls[0][0]).toMatchObject({
      event: 'ops.withdrawal.sla_overdue',
      occurrenceId: '6a9cf37806b605463f5437b1',
      vars: { dueAt: '09-09-2026', count: '4 of 3' },
    });
    expect(dispatch.mock.calls[1][0]).toMatchObject({
      event: 'ops.withdrawal.sla_due',
      occurrenceId: 'bbbbbbbbbbbbbbbbbbbbbbbb',
      vars: {
        reference: 'bbbbbbbbbbbbbbbbbbbbbbbb',
        occurredAt: '2026-09-08T03:00:00.000Z',
        dueAt: '11-09-2026',
        count: '2 of 3',
      },
    });
  });

  it('given one paused bank day > then the row says "1 working day"', async () => {
    const { service, dispatch } = build([row({ sla_paused_bank_days: 1 })]);

    await service.sweepAndAlert(new Date('2026-09-08T23:00:00.000Z'));

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0][0].event).toBe('ops.withdrawal.sla_due');
    expect(dispatch.mock.calls[0][0].vars).toEqual({
      amount: '244.00',
      currency: 'THB',
      method: 'bank_transfer',
      reference: '6a9cf37806b605463f5437b1',
      userRef: '1d2c38',
      occurredAt: '2026-09-06T05:00:40.000Z',
      dueAt: '10-09-2026',
      count: '2 of 3',
      pausedDays: '1 working day',
    });
  });

  // #4809: a voided MyCashback half no longer settles (#810), so the amount
  // ops wire leaves it out, as the member's payout-details notices do
  // (`liveCompanionTotals`, pinned by #4807).
  describe('a voided MyCashback half (#4809)', () => {
    const voidedAt = new Date('2026-09-06T06:00:00.000Z');

    it('given a live half and a voided half > then the amount leaves the voided half out', async () => {
      const { service, dispatch, find } = build(
        [row({ amount_total: 500, withdraw_fee_final: 10 })],
        [
          {
            parent_withdraw_id: '6a9cf37806b605463f5437b1',
            amount_total: 40,
            status: 'pending',
            mycashback_voided_at: null,
          },
          {
            parent_withdraw_id: '6a9cf37806b605463f5437b1',
            amount_total: 25,
            status: 'pending',
            mycashback_voided_at: voidedAt,
          },
        ],
      );

      await service.sweepAndAlert(new Date('2026-09-07T23:00:00.000Z'));

      expect(dispatch).toHaveBeenCalledTimes(1);
      expect(dispatch.mock.calls[0][0].vars.amount).toBe('530.00');
      expect(find.mock.calls[1][0]).toEqual({
        parent_withdraw_id: {
          $in: [new Types.ObjectId('6a9cf37806b605463f5437b1')],
        },
        mycashback_voided_at: null,
      });
    });

    it('given only a voided half > then the amount is the GoGoCash half less the fee', async () => {
      const { service, dispatch } = build(
        [row({ amount_total: 500, withdraw_fee_final: 10 })],
        [
          {
            parent_withdraw_id: '6a9cf37806b605463f5437b1',
            amount_total: 25,
            status: 'pending',
            mycashback_voided_at: voidedAt,
          },
        ],
      );

      await service.sweepAndAlert(new Date('2026-09-07T23:00:00.000Z'));

      expect(dispatch.mock.calls[0][0].vars.amount).toBe('490.00');
    });
  });

  // #4809, with the rule #4965 set for page 7: every request this sweep reads
  // is pending, so its money is still to be sent, and a live MyCashback half
  // adds to the amount ops wire only while the half's own money is still to
  // be sent too: pending or awaiting payout details, any case or spacing
  // (`ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES`). A half rejected or
  // returned on its own is back in the member's balance, and one approved,
  // paid or completed on its own has already left GoGoCash, so wiring it
  // again pays it twice.
  describe('a MyCashback half whose money is no longer to be sent (#4809, the #4965 rule)', () => {
    const parentId = '6a9cf37806b605463f5437b1';
    const nearlyDue = new Date('2026-09-07T23:00:00.000Z');
    const half = (fields: Record<string, unknown>) => ({
      parent_withdraw_id: parentId,
      amount_total: 40,
      mycashback_voided_at: null,
      ...fields,
    });
    const amountFor = async (halves: Record<string, unknown>[]) => {
      const { service, dispatch } = build(
        [row({ amount_total: 500, withdraw_fee_final: 10 })],
        halves,
      );
      await service.sweepAndAlert(nearlyDue);
      expect(dispatch).toHaveBeenCalledTimes(1);
      return dispatch.mock.calls[0][0].vars.amount as string;
    };

    it('given a pending half of 40 and a half of 25 rejected on its own > then ops are told 530.00, not 555.00', async () => {
      await expect(
        amountFor([
          half({ status: 'pending' }),
          half({ status: 'rejected', amount_total: 25 }),
        ]),
      ).resolves.toBe('530.00');
    });

    it.each([
      ['pending', { status: 'pending' }],
      ['awaiting_payout_details', { status: 'awaiting_payout_details' }],
      ["' Pending '", { status: ' Pending ' }],
      ["'AWAITING_PAYOUT_DETAILS '", { status: 'AWAITING_PAYOUT_DETAILS ' }],
    ])(
      'given a half stored as %s > then it is still to be sent and adds (530.00)',
      async (_label, fields) => {
        await expect(amountFor([half(fields)])).resolves.toBe('530.00');
      },
    );

    it.each([
      ['rejected', { status: 'rejected' }],
      ['returned', { status: 'returned' }],
      ['approved', { status: 'approved' }],
      ['paid', { status: 'paid' }],
      ['completed', { status: 'completed' }],
      ["' Approved '", { status: ' Approved ' }],
      ['cancelled (outside the vocabulary)', { status: 'cancelled' }],
      ['no status', {}],
    ])(
      'given a half stored as %s > then it is not to be sent and adds nothing (490.00)',
      async (_label, fields) => {
        await expect(amountFor([half(fields)])).resolves.toBe('490.00');
      },
    );

    it('given every status the API knows > then a half adds exactly when page 7 counts its money as still to be sent', async () => {
      const unsent =
        ADMIN_V2_DASHBOARD_UNSENT_WITHDRAW_STATUSES as readonly string[];
      for (const status of WITHDRAW_KNOWN_STATUSES) {
        await expect(amountFor([half({ status })])).resolves.toBe(
          unsent.includes(status) ? '530.00' : '490.00',
        );
      }
    });
  });

  describe('a row whose own MyCashback void stamp is set (#4809)', () => {
    const nearlyDue = new Date('2026-09-07T23:00:00.000Z');
    const unvoided: Array<[string, Record<string, unknown>]> = [
      ['null', { mycashback_voided_at: null }],
      ['missing', {}],
    ];

    it('given a pending row whose own void stamp is set > then it is never paged', async () => {
      const { service, dispatch } = build([
        row({ mycashback_voided_at: new Date('2026-08-01T00:00:00.000Z') }),
      ]);

      await expect(service.sweepAndAlert(nearlyDue)).resolves.toEqual({
        alerted: 0,
        status: 'noop',
      });
      expect(dispatch).not.toHaveBeenCalled();
    });

    it.each(unvoided)(
      'given the same row with the stamp %s > then it is paged as before',
      async (_label, stamp) => {
        const { service, dispatch } = build([row({ ...stamp })]);

        await expect(service.sweepAndAlert(nearlyDue)).resolves.toEqual({
          alerted: 1,
          status: 'sent',
        });
        expect(dispatch).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe('what it logs (#6401 Part 9)', () => {
    const dueNow = new Date('2026-09-07T23:00:00.000Z');
    const BANK = {
      account_number: '123-4-56789-0',
      account_name: 'Somchai Jaidee',
      bank_name: 'Kasikorn',
    };

    function withFind(find: jest.Mock) {
      const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
      const service = new WithdrawSlaReminderService(
        new MongoAlertDigestsAdapter(
          {} as never,
          {} as never,
          { find } as never,
          {} as never,
        ),
        { dispatch } as never,
      );
      return { service, dispatch };
    }

    it('logs nothing on any channel when it sends, and never a bank detail or the member id', async () => {
      const { service } = build([row({ ...BANK })]);
      const capture = captureEveryLog();
      try {
        await expect(service.sweepAndAlert(dueNow)).resolves.toEqual({
          alerted: 1,
          status: 'sent',
        });

        expect(capture.calls).toEqual([]);
        expect(capture.writes).toEqual([]);
        for (const secret of [
          BANK.account_number,
          BANK.account_name,
          BANK.bank_name,
          '695b433ae1e210338c1d2c38',
        ]) {
          expect(capture.dump()).not.toContain(secret);
        }
      } finally {
        capture.restore();
      }
    });

    it('logs one error line with the stack when the first read fails, and nothing else on any channel', async () => {
      const { service, dispatch } = withFind(
        jest.fn(() => {
          throw new Error('mongo down');
        }),
      );
      const capture = captureEveryLog();
      try {
        await expect(service.sweepAndAlert(dueNow)).resolves.toEqual({
          alerted: 0,
          status: 'failed',
        });

        expect(capture.calls).toEqual([
          {
            via: 'Logger.prototype.error',
            args: [
              'Withdraw SLA reminder sweep failed.',
              expect.stringContaining('mongo down'),
            ],
          },
        ]);
        expect(capture.writes).toEqual([]);
        expect(dispatch).not.toHaveBeenCalled();
      } finally {
        capture.restore();
      }
    });

    it('sends no email at all, and logs one error line, when the halves cannot be read: an amount without its half would be wrong', async () => {
      const find = jest
        .fn()
        .mockReturnValueOnce({
          sort: () => ({ limit: () => ({ lean: async () => [row()] }) }),
        })
        .mockReturnValueOnce({
          lean: async () => {
            throw new Error('mongo down');
          },
        });
      const { service, dispatch } = withFind(find);
      const capture = captureEveryLog();
      try {
        await expect(service.sweepAndAlert(dueNow)).resolves.toEqual({
          alerted: 0,
          status: 'failed',
        });

        expect(dispatch).not.toHaveBeenCalled();
        expect(capture.calls).toEqual([
          {
            via: 'Logger.prototype.error',
            args: [
              'Withdraw SLA reminder sweep failed.',
              expect.stringContaining('mongo down'),
            ],
          },
        ]);
        expect(capture.writes).toEqual([]);
      } finally {
        capture.restore();
      }
    });
  });
});
