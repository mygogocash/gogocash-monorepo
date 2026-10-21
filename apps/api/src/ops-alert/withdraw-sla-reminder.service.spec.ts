import { WithdrawSlaReminderService } from './withdraw-sla-reminder.service';

describe('WithdrawSlaReminderService', () => {
  function build(
    rows: Record<string, unknown>[],
    companions: Record<string, unknown>[] = [],
    dispatchImpl?: (input: { occurrenceId: string }) => { status: string },
  ) {
    const lean = jest.fn().mockResolvedValue(rows);
    const limit = jest.fn().mockReturnValue({ lean });
    const sort = jest.fn().mockReturnValue({ limit });
    const find = jest
      .fn()
      .mockImplementation((filter: Record<string, unknown>) => {
        if (filter.parent_withdraw_id) {
          return { lean: jest.fn().mockResolvedValue(companions) };
        }
        return { sort };
      });
    const dispatch = jest.fn().mockImplementation((input) => {
      if (dispatchImpl) return Promise.resolve(dispatchImpl(input));
      return Promise.resolve({ status: 'sent' });
    });
    const service = new WithdrawSlaReminderService(
      { find } as never,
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
      status: { $in: ['pending', 'awaiting_payout_details'] },
      method: 'bank_transfer',
      $or: [
        { parent_withdraw_id: { $exists: false } },
        { parent_withdraw_id: null },
      ],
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
        },
        { parent_withdraw_id: '6a9cf37806b605463f5437b1', amount_total: 0.009 },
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
});
