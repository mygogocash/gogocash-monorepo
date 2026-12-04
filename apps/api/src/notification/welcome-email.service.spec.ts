import { Logger } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { BrandedEmailRenderer } from 'src/email/branded-email.renderer';
import { EmailService } from 'src/email/email.service';
import { projectFields } from 'src/test-support/project-fields';
import { User } from 'src/user/schemas/user.schema';
import { MongoUserReadAdapter } from 'src/user/user-read.mongo.adapter';
import { UserReadPort } from 'src/user/user-read.port';
import { renderNotificationCopy } from './notification-copy.catalog';
import { NotificationDeliveryPort } from './notification-delivery.port';
import { NotificationPreferencePort } from './notification-preference.port';
import { NotificationService } from './notification.service';
import { NotificationDeliverySchema } from './schemas/notification-delivery.schema';
import { isWelcomeEmailEnabled } from './welcome-email-enabled';
import {
  WELCOME_FRESH_ACCOUNT_WINDOW_MS,
  WelcomeEmailService,
} from './welcome-email.service';
import { NOTIFICATION_MEMBER_READ_PORT_PROVIDER } from './notification-member-read.mongo.adapter';

/**
 * #5726 slice 5.6: one welcome email per account, after the email is verified.
 *
 * The first half uses a stand-in for the dispatcher to pin WHEN the service
 * asks for a send. The second half runs the REAL dispatcher over a delivery
 * ledger that refuses a repeated `idempotency_key`, to pin that an account is
 * welcomed once however many times and ways it is asked.
 */

const NOW = new Date('2026-11-12T10:00:00.000Z');

/** The hex id of an account created `ms` before NOW (an ObjectId carries its creation second). */
function idCreatedAgo(ms: number): string {
  return Types.ObjectId.createFromTime(
    Math.floor((NOW.getTime() - ms) / 1000),
  ).toHexString();
}

const MINUTE = 60_000;

let savedSwitch: string | undefined;

beforeEach(() => {
  savedSwitch = process.env.WELCOME_EMAIL_ENABLED;
  process.env.WELCOME_EMAIL_ENABLED = '1';
});

afterEach(() => {
  if (savedSwitch === undefined) delete process.env.WELCOME_EMAIL_ENABLED;
  else process.env.WELCOME_EMAIL_ENABLED = savedSwitch;
  jest.restoreAllMocks();
});

describe('isWelcomeEmailEnabled', () => {
  it.each([
    [undefined, false],
    ['', false],
    ['0', false],
    ['true', false],
    ['yes', false],
    [' 1 ', false],
    ['1', true],
  ])(
    'given %p > then the welcome switch reads %p (only the literal 1 opens it)',
    (value, expected) => {
      expect(isWelcomeEmailEnabled({ WELCOME_EMAIL_ENABLED: value })).toBe(
        expected,
      );
    },
  );

  it('given the process environment > then it is read on every call, not at load', () => {
    delete process.env.WELCOME_EMAIL_ENABLED;
    expect(isWelcomeEmailEnabled()).toBe(false);
    process.env.WELCOME_EMAIL_ENABLED = '1';
    expect(isWelcomeEmailEnabled()).toBe(true);
  });
});

interface UnitHarness {
  service: WelcomeEmailService;
  dispatch: jest.Mock;
  userModel: { findById: jest.Mock };
  selectedFields: jest.Mock;
}

async function buildUnit(
  member: Record<string, unknown> | null | Error,
): Promise<UnitHarness> {
  const dispatch = jest.fn().mockResolvedValue({ status: 'sent' });
  const selectedFields = jest.fn();
  const userModel = {
    findById: jest.fn(() => ({
      select: jest.fn((fields: unknown) => {
        selectedFields(fields);
        return {
          lean: jest.fn(() =>
            member instanceof Error
              ? Promise.reject(member)
              : Promise.resolve(member),
          ),
        };
      }),
    })),
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      WelcomeEmailService,
      {
        provide: UserReadPort,
        useValue: new MongoUserReadAdapter(userModel as never),
      },
      { provide: NotificationService, useValue: { dispatch } },
    ],
  }).compile();
  return {
    service: moduleRef.get(WelcomeEmailService),
    dispatch,
    userModel,
    selectedFields,
  };
}

describe('WelcomeEmailService > the switch', () => {
  it.each([undefined, '', '0', 'true', ' 1 '])(
    'given WELCOME_EMAIL_ENABLED=%p > then nothing is read and nothing is sent',
    async (value) => {
      if (value === undefined) delete process.env.WELCOME_EMAIL_ENABLED;
      else process.env.WELCOME_EMAIL_ENABLED = value;
      const h = await buildUnit({ email_verified: true });
      const id = idCreatedAgo(MINUTE);

      await h.service.sendAfterEmailVerified(id);
      await h.service.sendToFreshMember(id, NOW);

      expect(h.userModel.findById).not.toHaveBeenCalled();
      expect(h.dispatch).not.toHaveBeenCalled();
    },
  );
});

describe('WelcomeEmailService > sendAfterEmailVerified (the email link)', () => {
  it('given the switch on > then it dispatches the welcome, keyed on the account', async () => {
    const h = await buildUnit({ email_verified: true });
    const id = idCreatedAgo(90 * 24 * 60 * MINUTE);

    await h.service.sendAfterEmailVerified(id);

    // An old account qualifies here: the link proved the address just now.
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    expect(h.dispatch).toHaveBeenCalledWith({
      userId: id,
      event: 'account.welcome',
      // The ledger key is event:channel:occurrence and is unique across the
      // whole collection, so the occurrence is the account's own id.
      occurrenceId: id,
      vars: {},
    });
  });

  it('given the dispatcher throws > then the caller still gets an answer and no member detail is logged', async () => {
    const h = await buildUnit({ email_verified: true });
    h.dispatch.mockRejectedValue(new TypeError('boom for member@example.com'));
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const id = idCreatedAgo(MINUTE);

    await expect(h.service.sendAfterEmailVerified(id)).resolves.toBeUndefined();

    expect(error).toHaveBeenCalled();
    const logged = error.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('TypeError');
    expect(logged).not.toContain('member@example.com');
    expect(logged).not.toContain(id);
  });
});

describe('WelcomeEmailService > sendToFreshMember (the first language sync of a new account)', () => {
  it('given an account made minutes ago with a verified email > then it dispatches, reading only email_verified', async () => {
    const h = await buildUnit({ email_verified: true });
    const id = idCreatedAgo(5 * MINUTE);

    await h.service.sendToFreshMember(id, NOW);

    expect(h.selectedFields).toHaveBeenCalledWith({ email_verified: 1 });
    expect(h.dispatch).toHaveBeenCalledTimes(1);
    expect(h.dispatch).toHaveBeenCalledWith({
      userId: id,
      event: 'account.welcome',
      occurrenceId: id,
      vars: {},
    });
  });

  it('reads email_verified through UserReadPort', async () => {
    const findEmailVerifiedById = jest.fn().mockResolvedValue({
      email_verified: true,
    });
    const moduleRef = await Test.createTestingModule({
      providers: [
        WelcomeEmailService,
        {
          provide: UserReadPort,
          useValue: {
            existsById: jest.fn(),
            findMarketById: jest.fn(),
            findEmailVerifiedById,
          },
        },
        {
          provide: NotificationService,
          useValue: {
            dispatch: jest.fn().mockResolvedValue({ status: 'sent' }),
          },
        },
      ],
    }).compile();
    const id = idCreatedAgo(MINUTE);
    await moduleRef.get(WelcomeEmailService).sendToFreshMember(id, NOW);
    expect(findEmailVerifiedById).toHaveBeenCalledTimes(1);
    expect(findEmailVerifiedById).toHaveBeenCalledWith(id);
  });

  it.each([[false], [undefined], [null]])(
    'given a new account whose email is not verified (%p) > then nothing is sent and the dispatcher is not asked',
    async (verified) => {
      // Not asking matters: a skipped dispatch is counted per event, and a
      // member who simply has no email yet is not a missed welcome.
      const h = await buildUnit({ email_verified: verified });

      await h.service.sendToFreshMember(idCreatedAgo(MINUTE), NOW);

      expect(h.dispatch).not.toHaveBeenCalled();
    },
  );

  it('given no account with that id > then nothing is sent', async () => {
    const h = await buildUnit(null);

    await h.service.sendToFreshMember(idCreatedAgo(MINUTE), NOW);

    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('given an account older than the window > then it is not welcomed and the member is not even read', async () => {
    // Every member syncs their language at every sign-in. Without this, the
    // day the switch goes on, each existing member's next launch would send
    // them a "welcome".
    const h = await buildUnit({ email_verified: true });

    await h.service.sendToFreshMember(
      idCreatedAgo(WELCOME_FRESH_ACCOUNT_WINDOW_MS + 1000),
      NOW,
    );
    await h.service.sendToFreshMember(
      idCreatedAgo(400 * 24 * 60 * MINUTE),
      NOW,
    );

    expect(h.userModel.findById).not.toHaveBeenCalled();
    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it('given an account exactly at the edge of the window > then it is still welcomed', async () => {
    const h = await buildUnit({ email_verified: true });

    await h.service.sendToFreshMember(
      idCreatedAgo(WELCOME_FRESH_ACCOUNT_WINDOW_MS),
      NOW,
    );

    expect(h.dispatch).toHaveBeenCalledTimes(1);
  });

  it('given an id dated well after now > then it is not treated as fresh', async () => {
    const h = await buildUnit({ email_verified: true });

    await h.service.sendToFreshMember(idCreatedAgo(-10 * MINUTE), NOW);

    expect(h.dispatch).not.toHaveBeenCalled();
  });

  it.each(['', '   ', 'not-an-id', '123', 'zzzzzzzzzzzzzzzzzzzzzzzz'])(
    'given the id %p > then nothing is read or sent and nothing throws',
    async (id) => {
      const h = await buildUnit({ email_verified: true });

      await expect(
        h.service.sendToFreshMember(id, NOW),
      ).resolves.toBeUndefined();

      expect(h.userModel.findById).not.toHaveBeenCalled();
      expect(h.dispatch).not.toHaveBeenCalled();
    },
  );

  it('given the member read fails > then nothing is sent, nothing throws, and only the error name is logged', async () => {
    const h = await buildUnit(
      new RangeError('read failed for member@example.com'),
    );
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const id = idCreatedAgo(MINUTE);

    await expect(h.service.sendToFreshMember(id, NOW)).resolves.toBeUndefined();

    expect(h.dispatch).not.toHaveBeenCalled();
    const logged = error.mock.calls.map((call) => String(call[0])).join('\n');
    expect(logged).toContain('RangeError');
    expect(logged).not.toContain('member@example.com');
    expect(logged).not.toContain(id);
  });
});

// ---------------------------------------------------------------------------
// One welcome per account, through the REAL dispatcher.
// ---------------------------------------------------------------------------

/**
 * A delivery ledger that behaves like the collection's unique index on
 * `idempotency_key`: a second insert of a key rejects with E11000. The test
 * "the index exists" below ties this double to the real schema, so the rule
 * cannot drift from what production enforces.
 */
function buildLedger() {
  const rows = new Map<string, Record<string, unknown>>();
  // One insert, as the collection does it: a repeated key is refused. Every
  // port method that writes a row goes through it, so `create.mock.calls` is
  // still the list of rows written, whichever method wrote them.
  const create = jest.fn(async (doc: Record<string, unknown>) => {
    const key = String(doc.idempotency_key);
    if (rows.has(key)) return 'duplicate' as const;
    rows.set(key, { ...doc });
    return 'inserted' as const;
  });
  return {
    rows,
    create,
    claimOccurrence: jest.fn(async (claim: Record<string, unknown>) =>
      (await create({
        user_id: claim.userId,
        event_key: claim.eventKey,
        channel: claim.channel,
        idempotency_key: claim.idempotencyKey,
        status: 'claimed',
      })) === 'inserted'
        ? 'claimed'
        : 'duplicate',
    ),
    recordActivity: jest.fn(async (row: Record<string, unknown>) =>
      (await create({
        user_id: row.userId,
        event_key: row.eventKey,
        channel: row.channel,
        idempotency_key: row.idempotencyKey,
        status: 'sent',
        sent_at: row.sentAt,
        vars: row.vars,
      })) === 'inserted'
        ? 'written'
        : 'duplicate',
    ),
    recordUndeliverableSkip: jest.fn(async (row: Record<string, unknown>) =>
      (await create({
        user_id: row.userId,
        event_key: row.eventKey,
        channel: row.channel,
        idempotency_key: row.idempotencyKey,
        status: 'skipped',
        skip_reason: 'undeliverable',
        undeliverable_reason: row.undeliverableReason,
      })) === 'inserted'
        ? 'written'
        : 'duplicate',
    ),
    settleAfterSend: jest.fn(
      async (key: string, settlement: Record<string, unknown>) => {
        const row = rows.get(key);
        if (row) Object.assign(row, settlement);
        return row ? 'applied' : 'lost';
      },
    ),
  };
}

type Member = {
  _id: string;
  email: string;
  email_verified: boolean;
  locale?: string;
  anonymized_at?: Date;
};

async function buildReal(
  members: Member[],
  preference: Record<string, unknown> | null = null,
) {
  const ledger = buildLedger();
  const sendEmail = jest.fn().mockResolvedValue({ providerMessageId: 'msg-1' });
  const userModel = {
    findById: jest.fn((id: unknown) => {
      const member = members.find((m) => m._id === String(id)) ?? null;
      return {
        lean: jest.fn().mockResolvedValue(member),
        select: jest.fn((fields: unknown) => ({
          lean: jest.fn().mockResolvedValue(projectFields(member, fields)),
        })),
      };
    }),
  };
  const moduleRef = await Test.createTestingModule({
    providers: [
      NotificationService,
      // #6400 Part 24a: the member reads, over the same User stand-in.
      NOTIFICATION_MEMBER_READ_PORT_PROVIDER,
      WelcomeEmailService,
      {
        provide: UserReadPort,
        useValue: new MongoUserReadAdapter(userModel as never),
      },
      { provide: getModelToken(User.name), useValue: userModel },
      {
        provide: NotificationPreferencePort,
        useValue: { findByUser: jest.fn(async () => preference) },
      },
      { provide: NotificationDeliveryPort, useValue: ledger },
      { provide: EmailService, useValue: { sendEmail } },
      {
        provide: BrandedEmailRenderer,
        useValue: new BrandedEmailRenderer({
          get: () => 'https://logo.test/gogocash-logo.png',
        } as never),
      },
    ],
  }).compile();
  return { service: moduleRef.get(WelcomeEmailService), ledger, sendEmail };
}

describe('WelcomeEmailService > one welcome per account (real dispatcher)', () => {
  const A = idCreatedAgo(2 * MINUTE);
  const B = idCreatedAgo(3 * MINUTE);
  const members: Member[] = [
    { _id: A, email: 'a@example.com', email_verified: true },
    { _id: B, email: 'b@example.com', email_verified: true },
  ];

  it('given the schema > then the ledger really is unique on idempotency_key (the rule the double above enforces)', () => {
    const unique = NotificationDeliverySchema.indexes().find(
      ([fields]) =>
        Object.keys(fields).length === 1 && fields.idempotency_key === 1,
    );
    expect(unique?.[1]).toMatchObject({ unique: true });
  });

  it('given the same account asked three ways, twice over > then exactly one email is sent', async () => {
    const h = await buildReal(members);

    await h.service.sendAfterEmailVerified(A);
    await h.service.sendAfterEmailVerified(A);
    await h.service.sendToFreshMember(A, NOW);
    await h.service.sendToFreshMember(A, NOW);

    expect(h.sendEmail).toHaveBeenCalledTimes(1);
    expect([...h.ledger.rows.keys()]).toEqual([`account.welcome:email:${A}`]);
  });

  it('given the same account asked at the same moment > then exactly one email is sent', async () => {
    const h = await buildReal(members);

    await Promise.all([
      h.service.sendAfterEmailVerified(A),
      h.service.sendAfterEmailVerified(A),
      h.service.sendToFreshMember(A, NOW),
      h.service.sendToFreshMember(A, NOW),
    ]);

    expect(h.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('given two different accounts > then each is welcomed once (the key is per account, not global)', async () => {
    const h = await buildReal(members);

    await h.service.sendAfterEmailVerified(A);
    await h.service.sendAfterEmailVerified(B);
    await h.service.sendAfterEmailVerified(A);

    expect(h.sendEmail).toHaveBeenCalledTimes(2);
    expect(h.sendEmail.mock.calls.map((call) => call[0].to).sort()).toEqual([
      'a@example.com',
      'b@example.com',
    ]);
  });

  it('given a member with no preference row at all > then the welcome is still sent, as one plain email with no Activity row', async () => {
    const h = await buildReal(members, null);

    await h.service.sendAfterEmailVerified(A);

    expect(h.sendEmail).toHaveBeenCalledTimes(1);
    const sent = h.sendEmail.mock.calls[0][0];
    expect(sent.to).toBe('a@example.com');
    expect(sent.subject).toBe('Welcome to GoGoCash');
    expect(sent.tags).toEqual({
      event: 'account.welcome',
      category: 'welcome',
    });
    expect(sent.idempotencyKey).toBe(`account.welcome:email:${A}`);
    // Only the email claim exists: no in_app, push or line row.
    const channels = h.ledger.create.mock.calls.map((call) => call[0].channel);
    expect(channels).toEqual(['email']);
  });

  it('given a member who switched email notifications off > then the welcome is still sent', async () => {
    const h = await buildReal(members, { user_id: A, email_enabled: false });

    await h.service.sendAfterEmailVerified(A);

    expect(h.sendEmail).toHaveBeenCalledTimes(1);
  });

  it('given a member whose language is Thai > then the email is the Thai welcome, and it carries its own fine print', async () => {
    const h = await buildReal([
      { _id: A, email: 'a@example.com', email_verified: true, locale: 'th' },
    ]);

    await h.service.sendAfterEmailVerified(A);

    const sent = h.sendEmail.mock.calls[0][0];
    const thai = renderNotificationCopy('account.welcome', {}, 'th');
    expect(sent.subject).toBe(thai.subject);
    expect(sent.subject).not.toBe('Welcome to GoGoCash');
    // The shared footer claims email notifications are on; this email is sent
    // whether or not they are, so it must not carry that claim.
    expect(sent.html).toContain(thai.finePrint);
    expect(sent.html).not.toContain('เปิดการแจ้งเตือนทางอีเมลไว้');
    expect(sent.text).toContain(thai.finePrint);
  });

  it('given an erased account > then nothing is sent', async () => {
    const h = await buildReal([
      {
        _id: A,
        email: 'a@example.com',
        email_verified: true,
        anonymized_at: new Date(),
      },
    ]);

    await h.service.sendAfterEmailVerified(A);

    expect(h.sendEmail).not.toHaveBeenCalled();
  });

  it('given an unverified email > then nothing is sent and the account is not marked as welcomed', async () => {
    const h = await buildReal([
      { _id: A, email: 'a@example.com', email_verified: false },
    ]);

    await h.service.sendAfterEmailVerified(A);

    expect(h.sendEmail).not.toHaveBeenCalled();
    // No claim was taken, so verifying the email later can still welcome them.
    expect(h.ledger.rows.size).toBe(0);
  });
});
