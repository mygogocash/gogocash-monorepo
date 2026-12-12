import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Types } from 'mongoose';

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { OpsAlertRecipientsService } from './ops-alert-recipients.service';
import { OPS_ALERT_EVENT_KEYS } from './ops-alert-event.catalog';
import { EmailService } from 'src/email/email.service';
import { MongoAlertDigestsAdapter } from './alert-digests.mongo.adapter';
import { MongoAlertLedgerAdapter } from './alert-ledger.mongo.adapter';
import { AlertLedgerPort } from './alert-ledger.port';
import { OpsAlertService } from './ops-alert.service';
import { EmailDeliveryError } from 'src/email/email-delivery-error';
import { OpsAlertDeliverySchema } from './schemas/ops-alert-delivery.schema';

const OPS_MAILBOX = 'info@gogocash.co';

interface Harness {
  service: OpsAlertService;
  deliveryModel: { create: jest.Mock; updateOne: jest.Mock };
  emailService: { sendEmail: jest.Mock };
  recipients: OpsAlertRecipientsService;
}

async function buildHarness(opts?: {
  recipient?: string | undefined;
}): Promise<Harness> {
  const recipient = opts && 'recipient' in opts ? opts.recipient : OPS_MAILBOX;

  const deliveryModel = {
    create: jest.fn().mockResolvedValue([{ _id: new Types.ObjectId() }]),
    updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
  };
  const emailService = {
    sendEmail: jest.fn().mockResolvedValue({ providerMessageId: 'msg-ops-1' }),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      OpsAlertService,
      {
        provide: AlertLedgerPort,
        useValue: new MongoAlertLedgerAdapter(deliveryModel as never),
      },
      { provide: EmailService, useValue: emailService },
      {
        // Real renderer, so the asserted html is the actual branded body.
        provide: BrandedEmailRenderer,
        useValue: new BrandedEmailRenderer({
          get: () => 'https://logo.test/gogocash-logo.png',
        } as never),
      },
      {
        // The real resolver with an empty admin collection, so every existing
        // assertion still describes "shared mailbox only" — the behaviour these
        // tests were written against.
        provide: OpsAlertRecipientsService,
        useValue: new OpsAlertRecipientsService(
          new MongoAlertDigestsAdapter(
            {} as never,
            {} as never,
            {} as never,
            {
              find: () => ({ select: () => ({ lean: async () => [] }) }),
            } as never,
          ),
        ),
      },
      {
        provide: ConfigService,
        useValue: {
          get: (key: string) =>
            key === 'env.OPS_ALERT_EMAIL' ? recipient : undefined,
        },
      },
    ],
  }).compile();

  return {
    service: moduleRef.get(OpsAlertService),
    deliveryModel,
    emailService,
    recipients: moduleRef.get(OpsAlertRecipientsService),
  };
}

/** Lets pending promise callbacks run, so a call that is not awaited shows. */
const flush = (): Promise<void> =>
  new Promise((resolve) => setImmediate(resolve));

describe('OpsAlertService', () => {
  it('sends to the configured ops mailbox and records the provider id', async () => {
    const { service, emailService, deliveryModel } = await buildHarness();

    const result = await service.dispatch({
      event: 'ops.withdrawal.requested',
      occurrenceId: 'withdrawal-1',
      vars: { amount: '1,500.00', currency: 'THB', method: 'bank_transfer' },
    });

    expect(result.status).toBe('sent');
    expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
    const payload = emailService.sendEmail.mock.calls[0][0];
    // An array now: the shared mailbox is always first, with any role holders
    // copied after it.
    expect(payload.to).toEqual([OPS_MAILBOX]);
    expect(payload.subject).toContain('1,500.00 THB');
    expect(payload.html).toContain('New withdrawal request');
    // #5724 slice 3.1: tagged as an ops alert with its own event key.
    expect(payload.tags).toEqual({
      event: 'ops.withdrawal.requested',
      category: 'ops',
    });
    expect(deliveryModel.updateOne).toHaveBeenCalledWith(
      { idempotency_key: 'ops.withdrawal.requested:email:withdrawal-1' },
      expect.objectContaining({
        $set: expect.objectContaining({
          status: 'sent',
          provider_message_id: 'msg-ops-1',
        }),
      }),
    );
    // #5722 slice 1.3: the ledger key is the transport's idempotency key, so a
    // retry inside the send cannot page the mailbox twice.
    expect(payload.idempotencyKey).toBe(
      'ops.withdrawal.requested:email:withdrawal-1',
    );
  });

  it('claims the ledger row BEFORE calling the provider, so a crash cannot double-send', async () => {
    const { service, deliveryModel, emailService } = await buildHarness();
    const order: string[] = [];
    deliveryModel.create.mockImplementation(() => {
      order.push('claim');
      return Promise.resolve([{}]);
    });
    emailService.sendEmail.mockImplementation(() => {
      order.push('send');
      return Promise.resolve({ providerMessageId: 'msg-ops-2' });
    });

    await service.dispatch({
      event: 'ops.withdrawal.requested',
      occurrenceId: 'withdrawal-2',
    });

    expect(order).toEqual(['claim', 'send']);
  });

  it('skips a duplicate occurrence without sending twice', async () => {
    const { service, emailService, deliveryModel } = await buildHarness();
    deliveryModel.create.mockRejectedValueOnce({ code: 11000 });

    const result = await service.dispatch({
      event: 'ops.withdrawal.requested',
      occurrenceId: 'withdrawal-3',
    });

    expect(result.status).toBe('skipped_duplicate');
    expect(emailService.sendEmail).not.toHaveBeenCalled();
  });

  describe('an alert its caller says is stale (isStale)', () => {
    it('is dropped right after its claim: nothing is sent, and the claim stays for good', async () => {
      const { service, emailService, deliveryModel } = await buildHarness();
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-stale-1',
        isStale: () => true,
      });

      expect(result.status).toBe('failed');
      expect(emailService.sendEmail).not.toHaveBeenCalled();
      // Claimed, and then neither marked sent nor marked failed: a failed row is
      // the signal for a manual replay, and replaying this one sends old news.
      expect(deliveryModel.create).toHaveBeenCalledTimes(1);
      expect(deliveryModel.updateOne).not.toHaveBeenCalled();
      expect(String(warn.mock.calls[0][0])).toContain(
        'was marked stale by its caller before it was sent',
      );
      warn.mockRestore();
    });

    it('is asked again after the recipient lookup, which can take long too, and sends nothing if it went stale meanwhile', async () => {
      const { service, emailService, deliveryModel, recipients } =
        await buildHarness();
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      // The lookup is held open: the claim has come back and the hook has said
      // no, and the lookup answers only once the caller has changed its mind.
      let answerLookup!: (to: string[]) => void;
      jest.spyOn(recipients, 'recipientsFor').mockImplementation(
        () =>
          new Promise<string[]>((resolve) => {
            answerLookup = resolve;
          }),
      );
      let stale = false;
      const isStale = jest.fn(() => stale);

      const pending = service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-stale-2',
        isStale,
      });
      while (answerLookup === undefined) await flush();
      // Asked once, right after the claim, while the lookup was started.
      expect(isStale).toHaveBeenCalledTimes(1);
      stale = true;
      answerLookup([OPS_MAILBOX]);
      const result = await pending;

      expect(isStale).toHaveBeenCalledTimes(2);
      expect(result.status).toBe('failed');
      expect(emailService.sendEmail).not.toHaveBeenCalled();
      expect(deliveryModel.updateOne).not.toHaveBeenCalled();
    });

    it('is sent as usual while the hook says no, and when the hook itself throws', async () => {
      const { service, emailService } = await buildHarness();

      const current = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-stale-3',
        isStale: () => false,
      });
      const broken = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-stale-4',
        isStale: () => {
          throw new Error('the hook broke');
        },
      });

      expect(current.status).toBe('sent');
      expect(broken.status).toBe('sent');
      expect(emailService.sendEmail).toHaveBeenCalledTimes(2);
    });

    it('is not asked about a duplicate, which ends before anything could be sent', async () => {
      const { service, deliveryModel } = await buildHarness();
      deliveryModel.create.mockRejectedValueOnce({ code: 11000 });
      const isStale = jest.fn(() => true);

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-stale-5',
        isStale,
      });

      expect(result.status).toBe('skipped_duplicate');
      expect(isStale).not.toHaveBeenCalled();
    });
  });

  describe('a caller that follows the mail transport (onSend)', () => {
    it('hears started, then accepted, around the send, and before the sent mark is written', async () => {
      const { service, emailService, deliveryModel } = await buildHarness();
      const order: string[] = [];
      deliveryModel.create.mockImplementation(() => {
        order.push('claim');
        return Promise.resolve([{}]);
      });
      emailService.sendEmail.mockImplementation(() => {
        order.push('send');
        return Promise.resolve({ providerMessageId: 'msg-ops-4' });
      });
      deliveryModel.updateOne.mockImplementation(() => {
        order.push('sent mark');
        return Promise.resolve({ modifiedCount: 1 });
      });

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-send-1',
        isStale: () => {
          order.push('stale?');
          return false;
        },
        onSend: (phase) => order.push(phase),
      });

      expect(result.status).toBe('sent');
      // `started` comes right after the last stale check and before the call:
      // nothing is asked of the caller once the mail may be on its way.
      expect(order).toEqual([
        'claim',
        'stale?',
        'stale?',
        'started',
        'send',
        'accepted',
        'sent mark',
      ]);
    });

    it('hears started, then failed, when the transport refuses, and before the row is marked failed', async () => {
      const { service, emailService, deliveryModel } = await buildHarness();
      const order: string[] = [];
      emailService.sendEmail.mockRejectedValueOnce(
        new EmailDeliveryError('rate_limited'),
      );
      deliveryModel.updateOne.mockImplementation(() => {
        order.push('failed mark');
        return Promise.resolve({ modifiedCount: 1 });
      });

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-send-2',
        onSend: (phase) => order.push(phase),
      });

      expect(result.status).toBe('failed');
      expect(order).toEqual(['started', 'failed', 'failed mark']);
    });

    it('hears nothing about a dispatch that ends before the send', async () => {
      const { service, deliveryModel, recipients } = await buildHarness();
      jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const heard: string[] = [];
      const onSend = (phase: string): number => heard.push(phase);

      // Stale as soon as the claim is back.
      await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-send-3',
        isStale: () => true,
        onSend,
      });
      // Another try holds the claim.
      deliveryModel.create.mockRejectedValueOnce({ code: 11000 });
      await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-send-4',
        onSend,
      });
      // The admin lookup fails.
      jest
        .spyOn(recipients, 'recipientsFor')
        .mockRejectedValueOnce(new Error('the lookup failed'));
      await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-send-5',
        onSend,
      });

      expect(heard).toEqual([]);
    });

    it('changes nothing when the hook throws: the mail still goes out, and a refusal is still recorded', async () => {
      const { service, emailService, deliveryModel } = await buildHarness();
      jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
      const onSend = (): void => {
        throw new Error('the hook broke');
      };

      const sent = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-send-6',
        onSend,
      });
      emailService.sendEmail.mockRejectedValueOnce(
        new EmailDeliveryError('rate_limited'),
      );
      const refused = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-send-7',
        onSend,
      });

      expect(sent.status).toBe('sent');
      expect(refused.status).toBe('failed');
      expect(emailService.sendEmail).toHaveBeenCalledTimes(2);
      expect(deliveryModel.updateOne).toHaveBeenCalledWith(
        { idempotency_key: 'ops.withdrawal.requested:email:withdrawal-send-7' },
        { $set: { status: 'failed', provider_error_kind: 'rate_limited' } },
      );
    });
  });

  it('records batch_size on the ledger for batched alerts', async () => {
    const { service, deliveryModel } = await buildHarness();

    await service.dispatch({
      event: 'ops.offers.pending_review_batch',
      occurrenceId: 'batch-digest-1',
      vars: { count: '12' },
      batchSize: 12,
    });

    expect(deliveryModel.create).toHaveBeenCalledWith(
      expect.objectContaining({ batch_size: 12, status: 'claimed' }),
    );
  });

  it('omits batch_size entirely for single-subject alerts', async () => {
    const { service, deliveryModel } = await buildHarness();

    await service.dispatch({
      event: 'ops.withdrawal.requested',
      occurrenceId: 'withdrawal-4',
    });

    expect(deliveryModel.create.mock.calls[0][0]).not.toHaveProperty(
      'batch_size',
    );
  });

  describe('never throws, because every caller is a money path', () => {
    it('resolves to failed when the transport rejects, and marks the row failed', async () => {
      const { service, emailService, deliveryModel } = await buildHarness();
      emailService.sendEmail.mockRejectedValueOnce(
        new Error('provider unavailable'),
      );

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-5',
      });

      expect(result.status).toBe('failed');
      // The claim is retained on purpose: re-alerting is worse than losing one.
      expect(deliveryModel.updateOne).toHaveBeenCalledWith(
        { idempotency_key: 'ops.withdrawal.requested:email:withdrawal-5' },
        { $set: { status: 'failed', provider_error_kind: 'internal' } },
      );
    });

    // #5722 slice 1.3: the ops ledger records the failure kind too.
    it('records the kind the transport gave when it fails', async () => {
      const { service, emailService, deliveryModel } = await buildHarness();
      emailService.sendEmail.mockRejectedValueOnce(
        new EmailDeliveryError('rate_limited'),
      );

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-5r',
      });

      expect(result.status).toBe('failed');
      expect(deliveryModel.updateOne).toHaveBeenCalledWith(
        { idempotency_key: 'ops.withdrawal.requested:email:withdrawal-5r' },
        { $set: { status: 'failed', provider_error_kind: 'rate_limited' } },
      );
      expect(OpsAlertDeliverySchema.path('provider_error_kind')).toBeDefined();
    });

    // #5722 review round 1: `failed` rows are the manual-replay signal, so an
    // alert Resend took must never be recorded as one.
    it('given Resend took the alert but the sent write fails > then the row is not marked failed, and the dispatch reports sent', async () => {
      const { service, emailService, deliveryModel } = await buildHarness();
      const errors = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation(() => undefined);
      deliveryModel.updateOne.mockImplementation(
        async (_filter: unknown, update: unknown) => {
          const set = (update as { $set?: { status?: string } }).$set;
          if (set?.status === 'sent') throw new Error('mongo blip');
          return { modifiedCount: 1 };
        },
      );

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-5s',
      });

      expect(emailService.sendEmail).toHaveBeenCalledTimes(1);
      expect(result.status).toBe('sent');
      expect(deliveryModel.updateOne).not.toHaveBeenCalledWith(
        { idempotency_key: 'ops.withdrawal.requested:email:withdrawal-5s' },
        { $set: expect.objectContaining({ status: 'failed' }) },
      );
      const logged = errors.mock.calls.flat().join('\n');
      expect(logged).toContain('sent but not recorded');
      expect(logged).not.toContain(OPS_MAILBOX);
      errors.mockRestore();
    });

    it('resolves to failed when the ledger write itself explodes', async () => {
      const { service, deliveryModel, emailService } = await buildHarness();
      // A non-duplicate mongo error must not be mistaken for a duplicate and
      // must not propagate into the withdrawal transaction that called us.
      deliveryModel.create.mockRejectedValueOnce(new Error('mongo down'));

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-6',
      });

      expect(result.status).toBe('failed');
      expect(emailService.sendEmail).not.toHaveBeenCalled();
    });

    it('resolves to failed when rendering explodes, without leaving the row claimed-only', async () => {
      const { service, deliveryModel } = await buildHarness();
      const branded = { renderOpsAlert: jest.fn() };
      // Reach into the constructed service to fail the render step specifically:
      // it happens after the claim, so the row must end up `failed`, not stuck.
      Object.assign(service as unknown as Record<string, unknown>, {
        branded,
      });
      branded.renderOpsAlert.mockRejectedValueOnce(new Error('render broke'));

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-6b',
      });

      expect(result.status).toBe('failed');
      expect(deliveryModel.updateOne).toHaveBeenCalledWith(
        { idempotency_key: 'ops.withdrawal.requested:email:withdrawal-6b' },
        { $set: { status: 'failed', provider_error_kind: 'internal' } },
      );
    });
  });

  describe('recipient configuration', () => {
    it.each([
      ['unset', undefined],
      ['blank', '   '],
      ['not an address', 'info'],
      [
        'a comma-separated list Resend would reject as one `to`',
        'a@b.co,c@d.co',
      ],
    ])('skips when OPS_ALERT_EMAIL is %s', async (_label, recipient) => {
      const { service, emailService, deliveryModel } = await buildHarness({
        recipient,
      });

      const result = await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId: 'withdrawal-7',
      });

      expect(result.status).toBe('skipped_not_configured');
      expect(emailService.sendEmail).not.toHaveBeenCalled();
      // No ledger row either: nothing was attempted, so nothing is claimed and a
      // later run with a fixed mailbox can still deliver this occurrence.
      expect(deliveryModel.create).not.toHaveBeenCalled();
    });
  });

  it('refuses to send without an occurrenceId, since there would be no fence', async () => {
    const { service, emailService } = await buildHarness();

    const result = await service.dispatch({
      event: 'ops.withdrawal.requested',
      occurrenceId: '   ',
    });

    expect(result.status).toBe('failed');
    expect(emailService.sendEmail).not.toHaveBeenCalled();
  });

  /**
   * The structural reason this service exists rather than a flag on
   * NotificationService: it must be impossible to aim an ops alert at a member.
   *
   * `OpsAlertInput` has no `userId` field, so the type blocks it at compile time;
   * `ops-alert.module.spec.ts` proves the module cannot even resolve the `User`
   * model. This asserts the runtime half — the recipient comes only from config,
   * so no per-call value can redirect it.
   */
  it('always addresses the configured mailbox, never a per-call recipient', async () => {
    const { service, emailService } = await buildHarness();

    for (const occurrenceId of ['withdrawal-8a', 'withdrawal-8b']) {
      await service.dispatch({
        event: 'ops.withdrawal.requested',
        occurrenceId,
        vars: { amount: '1', currency: 'THB', userRef: '439011' },
      });
    }

    const recipients = emailService.sendEmail.mock.calls.map(
      (call: [{ to: string[] }]) => call[0].to,
    );
    // Role holders may be COPIED (resolved from the admin collection), but the
    // list is never influenced by the dispatch input. With no admins wired in
    // this harness, the shared mailbox is the whole list.
    expect(recipients).toEqual([[OPS_MAILBOX], [OPS_MAILBOX]]);
  });

  it('renders no member opt-out instruction into an internal alert', async () => {
    const { service, emailService } = await buildHarness();

    await service.dispatch({
      event: 'ops.withdrawal.requested',
      occurrenceId: 'withdrawal-9',
    });

    const { html, text } = emailService.sendEmail.mock.calls[0][0];
    for (const body of [html, text]) {
      expect(body).not.toMatch(/account settings/i);
      expect(body).not.toMatch(/turn them off/i);
    }
    expect(text).toContain('automated internal GoGoCash operations alert');
  });
});

/**
 * The routing decision, proved end to end rather than only in the rule table.
 *
 * Operator's setup, 2026-09-03: `info@gogocash.co` on everything, the two
 * scheduler faults to super admins alone, everything else — withdrawals
 * included, as amended the same day — shared with the Admin (approver) tier.
 */
describe('OpsAlertService role routing', () => {
  const ADMINS = [
    { email: 'boss@gogocash.co', role: 'super_admin' },
    { email: 'ops@gogocash.co', role: 'admin' },
    { email: 'editor@gogocash.co', role: 'editor' },
    { email: 'viewer@gogocash.co', role: 'viewer' },
  ];

  async function harnessWithAdmins() {
    const emailService = {
      sendEmail: jest.fn().mockResolvedValue({ providerMessageId: 'pm-1' }),
    };
    const deliveryModel = {
      create: jest.fn().mockResolvedValue({}),
      updateOne: jest.fn().mockResolvedValue({}),
    };
    const adminModel = {
      find: (filter: { role?: { $in?: string[] } }) => ({
        select: () => ({
          lean: async () =>
            ADMINS.filter((a) => (filter?.role?.$in ?? []).includes(a.role)),
        }),
      }),
    };
    const moduleRef: TestingModule = await Test.createTestingModule({
      providers: [
        OpsAlertService,
        {
          provide: AlertLedgerPort,
          useValue: new MongoAlertLedgerAdapter(deliveryModel as never),
        },
        { provide: EmailService, useValue: emailService },
        {
          provide: BrandedEmailRenderer,
          useValue: new BrandedEmailRenderer({
            get: () => 'https://logo.test/l.png',
          } as never),
        },
        {
          provide: OpsAlertRecipientsService,
          useValue: new OpsAlertRecipientsService(
            new MongoAlertDigestsAdapter(
              {} as never,
              {} as never,
              {} as never,
              adminModel as never,
            ),
          ),
        },
        {
          provide: ConfigService,
          useValue: {
            get: (key: string) =>
              key === 'env.OPS_ALERT_EMAIL' ? OPS_MAILBOX : undefined,
          },
        },
      ],
    }).compile();
    return { service: moduleRef.get(OpsAlertService), emailService };
  }

  /**
   * A machine fault is the narrow case now. Nobody below super admin can
   * restart a worker, so copying the Admin tier would page someone who can only
   * forward the mail.
   */
  it('copies super admins alone on a scheduler fault', async () => {
    const { service, emailService } = await harnessWithAdmins();

    await service.dispatch({
      event: 'ops.scheduler.heartbeat_stale',
      occurrenceId: 'route-1',
    });

    expect(emailService.sendEmail.mock.calls[0][0].to).toEqual([
      OPS_MAILBOX,
      'boss@gogocash.co',
    ]);
  });

  /**
   * Withdrawals reach the Admin tier too. `approver` is the tier the API gates
   * withdrawal approval on, so leaving it off gave the people who press Approve
   * no notice a request had arrived.
   */
  it('copies both approval tiers on a withdrawal', async () => {
    const { service, emailService } = await harnessWithAdmins();

    await service.dispatch({
      event: 'ops.withdrawal.requested',
      occurrenceId: 'route-1b',
      vars: { amount: '1', currency: 'THB' },
    });

    expect(emailService.sendEmail.mock.calls[0][0].to).toEqual([
      OPS_MAILBOX,
      'boss@gogocash.co',
      'ops@gogocash.co',
    ]);
  });

  it('copies super admins and admins on shared operational work', async () => {
    const { service, emailService } = await harnessWithAdmins();

    await service.dispatch({
      event: 'ops.offers.pending_review_batch',
      occurrenceId: 'route-2',
      vars: { count: '3' },
    });

    expect(emailService.sendEmail.mock.calls[0][0].to).toEqual([
      OPS_MAILBOX,
      'boss@gogocash.co',
      'ops@gogocash.co',
    ]);
  });

  /** Editors and viewers can action none of these, so they receive none. */
  it('never copies an editor or a viewer', async () => {
    const { service, emailService } = await harnessWithAdmins();

    for (const event of OPS_ALERT_EVENT_KEYS) {
      await service.dispatch({ event, occurrenceId: `route-${event}` });
    }

    const everyone = emailService.sendEmail.mock.calls
      .flatMap((c: [{ to: string[] }]) => c[0].to)
      .join(' ');
    expect(everyone).not.toContain('editor@');
    expect(everyone).not.toContain('viewer@');
  });

  /** The shared mailbox is a floor: it appears on every alert without exception. */
  it('copies the shared mailbox on every declared alert', async () => {
    const { service, emailService } = await harnessWithAdmins();

    for (const event of OPS_ALERT_EVENT_KEYS) {
      await service.dispatch({ event, occurrenceId: `floor-${event}` });
    }

    for (const call of emailService.sendEmail.mock.calls) {
      expect(call[0].to[0]).toBe(OPS_MAILBOX);
    }
  });
});
