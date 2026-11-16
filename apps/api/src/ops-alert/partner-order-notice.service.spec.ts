import { MongoPartnerOrderNoticeAdapter } from './partner-order-notice.mongo.adapter';
import { PartnerOrderNoticeService } from './partner-order-notice.service';
import { CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV } from './partner-order-notice';
import {
  renderOpsAlertEvent,
  type OpsAlertVars,
} from './ops-alert-event.catalog';

describe('PartnerOrderNoticeService (#3133)', () => {
  const prior = process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV];

  afterEach(() => {
    if (prior === undefined) {
      delete process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV];
    } else {
      process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = prior;
    }
  });

  function harness(opts?: { withAlerts?: boolean }) {
    const create = jest.fn().mockResolvedValue({});
    const findOne = jest.fn();
    const aggregate = jest.fn();
    const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
    const service = new PartnerOrderNoticeService(
      new MongoPartnerOrderNoticeAdapter({
        create,
        findOne,
        aggregate,
      } as never),
      opts?.withAlerts === false ? undefined : ({ dispatch } as never),
    );
    return { service, create, findOne, aggregate, dispatch };
  }

  const RECEIVED_AT = new Date('2026-10-07T05:00:00.000Z');

  it('writes a saved notice with only the fields the log keeps, and does not alert', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, create, dispatch } = harness();

    await service.record({
      partner: 'involve',
      outcome: 'saved',
      reason: 'pending',
      conversion_id: 9001,
      offer_id: 10,
      conversion_status: 'pending',
      received_at: RECEIVED_AT,
    });

    expect(create).toHaveBeenCalledWith({
      received_at: RECEIVED_AT,
      partner: 'involve',
      outcome: 'saved',
      reason: 'pending',
      conversion_id: '9001',
      offer_id: 10,
      conversion_status: 'pending',
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('stores free text as unknown and drops a malformed id', async () => {
    const { service, create } = harness();

    await service.record({
      partner: 'involve',
      outcome: 'dropped',
      reason: 'token=abc&secret=1',
      conversion_id: '1 OR 1=1',
      offer_id: Number.NaN,
      conversion_status: 'Pending; drop table',
      received_at: RECEIVED_AT,
    });

    expect(create).toHaveBeenCalledWith({
      received_at: RECEIVED_AT,
      partner: 'involve',
      outcome: 'dropped',
      reason: 'unknown',
    });
  });

  it('alerts a failed save once per conversion, reason and Bangkok day while the switch is on', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness();

    await service.record({
      partner: 'involve',
      outcome: 'save_failed',
      reason: 'refused',
      conversion_id: 9002,
      offer_id: 20,
      received_at: RECEIVED_AT,
    });

    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.conversion.save_failed',
      occurrenceId: 'save-failed:involve:9002:refused:2026-10-07',
      vars: {
        count: '1',
        reason: 'refused',
        machine: 'Involve Asia',
        occurredAt: RECEIVED_AT.toISOString(),
        reference: '9002',
        offerId: '20',
      },
    });
  });

  it('logs a failed save without alerting while the switch is off', async () => {
    delete process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV];
    const { service, create, dispatch } = harness();

    await service.record({
      partner: 'involve',
      outcome: 'save_failed',
      reason: 'refused',
      conversion_id: 9003,
    });

    expect(create).toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('still alerts a failed save when the log write itself fails', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, create, dispatch } = harness();
    create.mockRejectedValue(new Error('mongo down'));

    await expect(
      service.record({
        partner: 'involve',
        outcome: 'save_failed',
        reason: 'ingest_exception',
        conversion_id: 9004,
        received_at: RECEIVED_AT,
      }),
    ).resolves.toBeUndefined();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it('never throws: not when the log write fails, not when the alert fails', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, create, dispatch } = harness();
    create.mockRejectedValue(new Error('mongo down'));
    dispatch.mockRejectedValue(new Error('mail down'));

    await expect(
      service.record({
        partner: 'involve',
        outcome: 'saved',
        reason: 'pending',
      }),
    ).resolves.toBeUndefined();
    await expect(
      service.record({
        partner: 'involve',
        outcome: 'save_failed',
        reason: 'refused',
      }),
    ).resolves.toBeUndefined();
  });

  it('works without the ops alert service wired', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, create } = harness({ withAlerts: false });

    await expect(
      service.record({
        partner: 'involve',
        outcome: 'save_failed',
        reason: 'refused',
      }),
    ).resolves.toBeUndefined();
    expect(create).toHaveBeenCalled();
  });

  it('never puts a member identifier into a save-failure alert', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness();

    await service.record({
      partner: 'involve',
      outcome: 'save_failed',
      reason: 'refused',
      conversion_id: 9005,
      received_at: RECEIVED_AT,
    });

    expect(JSON.stringify(dispatch.mock.calls[0][0])).not.toMatch(
      /user_id|aff_sub|@|phone|token/i,
    );
  });

  it('reads the newest notice time for one partner', async () => {
    const { service, findOne } = harness();
    const sort = jest.fn(() => ({
      select: () => ({
        lean: async () => ({ received_at: RECEIVED_AT }),
      }),
    }));
    findOne.mockReturnValue({ sort });

    await expect(service.latestReceivedAt('involve')).resolves.toEqual(
      RECEIVED_AT,
    );
    expect(findOne).toHaveBeenCalledWith({ partner: 'involve' });
    expect(sort).toHaveBeenCalledWith({ received_at: -1 });
  });

  it('answers null when no notice was ever logged', async () => {
    const { service, findOne } = harness();
    findOne.mockReturnValue({
      sort: () => ({ select: () => ({ lean: async () => null }) }),
    });

    await expect(service.latestReceivedAt('involve')).resolves.toBeNull();
  });

  it('counts one window by outcome and ignores an unknown outcome', async () => {
    const { service, aggregate } = harness();
    aggregate.mockResolvedValue([
      { _id: 'saved', count: 8 },
      { _id: 'held', count: 2 },
      { _id: 'save_failed', count: 1 },
      { _id: 'something_else', count: 5 },
    ]);
    const from = new Date('2026-10-05T17:00:00.000Z');
    const to = new Date('2026-10-06T17:00:00.000Z');

    await expect(service.totalsBetween('involve', from, to)).resolves.toEqual({
      partner: 'involve',
      total: 11,
      saved: 8,
      held: 2,
      dropped: 0,
      save_failed: 1,
    });
    expect(aggregate).toHaveBeenCalledWith([
      { $match: { partner: 'involve', received_at: { $gte: from, $lt: to } } },
      { $group: { _id: '$outcome', count: { $sum: 1 } } },
    ]);
  });

  it('#3107 D36 > counts the postbacks that waited for the daily pull in one window, and names each order once with its latest arrival', async () => {
    const { service, aggregate } = harness();
    const first = new Date('2026-10-06T09:00:00.000Z');
    const second = new Date('2026-10-06T04:00:00.000Z');
    aggregate.mockResolvedValue([
      { _id: '9101', count: 2, latest_at: first },
      { _id: '9102', count: 1, latest_at: second },
    ]);
    const from = new Date('2026-10-05T17:00:00.000Z');
    const to = new Date('2026-10-06T17:00:00.000Z');

    await expect(
      service.awaitingPullBetween('involve', from, to),
    ).resolves.toEqual({
      postbacks: 3,
      orders: [
        { conversion_id: '9101', latest_at: first },
        { conversion_id: '9102', latest_at: second },
      ],
    });
    expect(aggregate).toHaveBeenCalledWith([
      {
        $match: {
          partner: 'involve',
          received_at: { $gte: from, $lt: to },
          outcome: 'dropped',
          reason: 'postback_awaits_pull',
        },
      },
      {
        $group: {
          _id: '$conversion_id',
          count: { $sum: 1 },
          latest_at: { $max: '$received_at' },
        },
      },
    ]);
  });

  it('#3107 D36 > given a waiting postback logged without a conversion id > then it is counted but names no order', async () => {
    const { service, aggregate } = harness();
    const at = new Date('2026-10-06T09:00:00.000Z');
    aggregate.mockResolvedValue([
      { _id: null, count: 1, latest_at: at },
      { _id: '9101', count: 1, latest_at: at },
    ]);

    await expect(
      service.awaitingPullBetween(
        'involve',
        new Date('2026-10-05T17:00:00.000Z'),
        new Date('2026-10-06T17:00:00.000Z'),
      ),
    ).resolves.toEqual({
      postbacks: 2,
      orders: [{ conversion_id: '9101', latest_at: at }],
    });
  });

  it('#3133 > given an Optimise save that was refused > then the alert names Optimise and the order', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness();

    await service.record({
      partner: 'optimise',
      outcome: 'save_failed',
      reason: 'refused',
      conversion_id: 'OPT-1',
      offer_id: 20,
      received_at: RECEIVED_AT,
    });

    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.conversion.save_failed',
      occurrenceId: 'save-failed:optimise:OPT-1:refused:2026-10-07',
      vars: {
        count: '1',
        reason: 'refused',
        machine: 'Optimise',
        occurredAt: RECEIVED_AT.toISOString(),
        reference: 'OPT-1',
        offerId: '20',
      },
    });
  });

  it('#3133 > given an AccessTrade save that threw > then the alert names AccessTrade and the order', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness();

    await service.record({
      partner: 'accesstrade',
      outcome: 'save_failed',
      reason: 'ingest_exception',
      conversion_id: 'ACT-1',
      offer_id: 20,
      received_at: RECEIVED_AT,
    });

    expect(dispatch).toHaveBeenCalledWith({
      event: 'ops.conversion.save_failed',
      occurrenceId: 'save-failed:accesstrade:ACT-1:ingest_exception:2026-10-07',
      vars: {
        count: '1',
        reason: 'ingest_exception',
        machine: 'AccessTrade',
        occurredAt: RECEIVED_AT.toISOString(),
        reference: 'ACT-1',
        offerId: '20',
      },
    });
  });

  it('#3133 > given an Optimise save that threw > then the email does not promise a resend or a by-hand re-read', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness();

    await service.record({
      partner: 'optimise',
      outcome: 'save_failed',
      reason: 'ingest_exception',
      conversion_id: 'OPT-1',
      offer_id: 20,
      received_at: RECEIVED_AT,
    });

    const sent = dispatch.mock.calls[0]?.[0] as
      { vars?: OpsAlertVars } | undefined;
    const rendered = renderOpsAlertEvent(
      'ops.conversion.save_failed',
      sent?.vars ?? {},
    );

    expect(rendered.lines).toEqual([
      'A partner sent an order notice and GoGoCash could not save it. The partner got an error back, but it is not known whether this partner sends the notice again.',
    ]);
    expect(rendered.closingLines).toEqual([
      'Conversion Management re-reads single orders from Involve only. Check this order on the Optimise dashboard, and send this email to a developer.',
    ]);
  });

  it('#3133 > given an Involve save that threw > then the email keeps the resend promise and the Conversion Management step', async () => {
    process.env[CONVERSION_SAVE_FAILURE_ALERT_ENABLED_ENV] = '1';
    const { service, dispatch } = harness();

    await service.record({
      partner: 'involve',
      outcome: 'save_failed',
      reason: 'ingest_exception',
      conversion_id: 9006,
      offer_id: 20,
      received_at: RECEIVED_AT,
    });

    const sent = dispatch.mock.calls[0]?.[0] as
      { vars?: OpsAlertVars } | undefined;
    const rendered = renderOpsAlertEvent(
      'ops.conversion.save_failed',
      sent?.vars ?? {},
    );

    expect(rendered.lines).toEqual([
      'A partner sent an order notice and GoGoCash could not save it. The partner got an error back, so it will send that notice again.',
    ]);
    expect(rendered.closingLines).toEqual([
      'Open Conversion Management and re-read this order from the partner. If it still does not save, send this email to a developer.',
    ]);
  });
});
