import { createHash } from 'node:crypto';
import { Types } from 'mongoose';

import {
  activeUndeliverableMark,
  clearEmailUndeliverable,
  emailAddressFingerprint,
  markEmailUndeliverable,
  undeliverableReasonOf,
  undeliverableSkipEnabled,
} from './email-undeliverable';
import { MongoResendWebhookAdapter } from './resend-webhook/resend-webhook.mongo.adapter';

/**
 * #5724 slice 3.2: the suppression mark's rules, on fakes. The real-Mongo
 * spec (`email-undeliverable.mongo.spec.ts`) proves the writes land and that
 * Mongoose keeps the fields.
 */

const ADDRESS = 'bounced.member@example.com';
const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

describe('emailAddressFingerprint', () => {
  it('is the sha256 of the trimmed, lower-cased address, so case and spaces do not make a second address', () => {
    expect(emailAddressFingerprint(ADDRESS)).toBe(sha256(ADDRESS));
    expect(emailAddressFingerprint('  Bounced.Member@Example.COM ')).toBe(
      sha256(ADDRESS),
    );
  });

  it('has no fingerprint for a blank or non-string value', () => {
    for (const value of ['', '   ', null, undefined, 42, {}, ['a@b.c']]) {
      expect(emailAddressFingerprint(value)).toBeNull();
    }
  });
});

describe('undeliverableReasonOf', () => {
  it('a Permanent bounce is a hard bounce, whatever its sub-type', () => {
    for (const subType of ['General', 'NoEmail', 'Suppressed', undefined]) {
      expect(
        undeliverableReasonOf({
          type: 'email.bounced',
          bounceType: 'Permanent',
          bounceSubType: subType,
        }),
      ).toBe('hard_bounce');
    }
    expect(
      undeliverableReasonOf({ type: 'email.bounced', bounceType: 'permanent' }),
    ).toBe('hard_bounce');
  });

  it('a Transient or Undetermined bounce, or one with no type, marks nothing', () => {
    for (const bounceType of ['Transient', 'Undetermined', undefined]) {
      expect(
        undeliverableReasonOf({ type: 'email.bounced', bounceType }),
      ).toBeNull();
    }
  });

  it('a complaint is a complaint', () => {
    expect(undeliverableReasonOf({ type: 'email.complained' })).toBe(
      'complaint',
    );
  });

  it('no other event marks the address', () => {
    for (const type of [
      'email.delivered',
      'email.delivery_delayed',
      'email.failed',
      'email.suppressed',
    ]) {
      expect(
        undeliverableReasonOf({ type, bounceType: 'Permanent' }),
      ).toBeNull();
    }
  });
});

describe('activeUndeliverableMark', () => {
  const marked = {
    email: ADDRESS,
    email_undeliverable_at: new Date('2026-11-07T01:02:00.000Z'),
    email_undeliverable_reason: 'hard_bounce',
    email_undeliverable_fingerprint: sha256(ADDRESS),
  };

  it('applies while the member still has the marked address', () => {
    expect(activeUndeliverableMark(marked)).toEqual({
      at: new Date('2026-11-07T01:02:00.000Z'),
      reason: 'hard_bounce',
    });
  });

  // #5724 review round 2, F2: the code clear finds the account by the stored
  // address as typed or lower-cased, and the app sends it lower-cased, so a
  // stored address with capitals or spaces could be marked but never cleared
  // by the member's code. A mark does not apply to such an address: it fails
  // open, as before this slice.
  it('does not apply to a stored address with capitals or surrounding spaces, which the code clear cannot find', () => {
    for (const email of [
      ' Bounced.Member@example.com',
      'Bounced.Member@Example.com',
      'bounced.member@example.com ',
    ]) {
      expect(activeUndeliverableMark({ ...marked, email })).toBeNull();
    }
  });

  it('is per address: a member whose address changed is not marked', () => {
    expect(
      activeUndeliverableMark({ ...marked, email: 'new.address@example.com' }),
    ).toBeNull();
  });

  it('no mark time, no fingerprint, or no address > not marked', () => {
    expect(
      activeUndeliverableMark({ ...marked, email_undeliverable_at: undefined }),
    ).toBeNull();
    expect(
      activeUndeliverableMark({
        ...marked,
        email_undeliverable_fingerprint: undefined,
      }),
    ).toBeNull();
    expect(activeUndeliverableMark({ ...marked, email: undefined })).toBeNull();
    expect(activeUndeliverableMark(null)).toBeNull();
  });

  it('a reason it does not know still marks, read as a hard bounce', () => {
    expect(
      activeUndeliverableMark({ ...marked, email_undeliverable_reason: 'x' }),
    ).toMatchObject({ reason: 'hard_bounce' });
  });
});

describe('markEmailUndeliverable', () => {
  const userId = new Types.ObjectId();
  const sentAt = new Date('2026-11-07T01:01:30.000Z');
  const at = new Date('2026-11-07T01:02:00.000Z');

  // #6400 Part 25b: the mark reads and writes through the webhook's port; the
  // model stand-in is wrapped in the real adapter.
  const overUsers = (users: unknown) =>
    new MongoResendWebhookAdapter(
      {} as never,
      {} as never,
      {} as never,
      users as never,
    );

  function fakeUsers(user: Record<string, unknown> | null, modified = 1) {
    return {
      findById: jest.fn(() => ({
        select: () => ({ lean: () => Promise.resolve(user) }),
      })),
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: modified }),
    };
  }

  it('marks the address when the event is about the address the member has now, in one compare-and-set', async () => {
    const users = fakeUsers({ _id: userId, email: ADDRESS });

    await expect(
      markEmailUndeliverable(overUsers(users), {
        userId,
        reason: 'hard_bounce',
        at,
        sentAt,
        recipientFingerprint: sha256(ADDRESS),
      }),
    ).resolves.toBe('marked');

    expect(users.updateOne).toHaveBeenCalledWith(
      {
        _id: userId,
        email: ADDRESS,
        email_undeliverable_fingerprint: { $ne: sha256(ADDRESS) },
        $or: [
          { email_undeliverable_cleared_at: null },
          { email_undeliverable_cleared_at: { $lt: sentAt } },
        ],
      },
      {
        $set: {
          email_undeliverable_at: at,
          email_undeliverable_reason: 'hard_bounce',
          email_undeliverable_fingerprint: sha256(ADDRESS),
        },
      },
    );
  });

  it('the member changed address since the send > nothing is marked', async () => {
    const users = fakeUsers({ _id: userId, email: 'new.address@example.com' });

    await expect(
      markEmailUndeliverable(overUsers(users), {
        userId,
        reason: 'complaint',
        at,
        sentAt,
        recipientFingerprint: sha256(ADDRESS),
      }),
    ).resolves.toBe('not_current_address');
    expect(users.updateOne).not.toHaveBeenCalled();
  });

  // #5724 review round 2, F2: such an address could be marked but never
  // cleared by the member's code (the clear matches the stored value).
  it('a stored address with capitals or surrounding spaces > nothing is marked', async () => {
    for (const email of [
      'Bounced.Member@Example.com',
      ' bounced.member@example.com',
    ]) {
      const users = fakeUsers({ _id: userId, email });
      await expect(
        markEmailUndeliverable(overUsers(users), {
          userId,
          reason: 'hard_bounce',
          at,
          sentAt,
          recipientFingerprint: sha256(ADDRESS),
        }),
      ).resolves.toBe('not_normalized');
      expect(users.updateOne).not.toHaveBeenCalled();
    }
  });

  it('no recipient fingerprint, no member or no address > nothing is marked', async () => {
    for (const [user, fingerprint] of [
      [{ _id: userId, email: ADDRESS }, undefined],
      [null, sha256(ADDRESS)],
      [{ _id: userId }, sha256(ADDRESS)],
    ] as const) {
      const users = fakeUsers(user);
      await expect(
        markEmailUndeliverable(overUsers(users), {
          userId,
          reason: 'hard_bounce',
          at,
          sentAt,
          recipientFingerprint: fingerprint,
        }),
      ).resolves.toBe('not_current_address');
      expect(users.updateOne).not.toHaveBeenCalled();
    }
  });

  it('already marked, cleared after the send, or the address moved meanwhile > unchanged', async () => {
    const users = fakeUsers({ _id: userId, email: ADDRESS }, 0);

    await expect(
      markEmailUndeliverable(overUsers(users), {
        userId,
        reason: 'hard_bounce',
        at,
        sentAt,
        recipientFingerprint: sha256(ADDRESS),
      }),
    ).resolves.toBe('unchanged');
  });

  it('a row with no send time can mark only an address never cleared', async () => {
    const users = fakeUsers({ _id: userId, email: ADDRESS });

    await markEmailUndeliverable(overUsers(users), {
      userId,
      reason: 'hard_bounce',
      at,
      sentAt: null,
      recipientFingerprint: sha256(ADDRESS),
    });

    const [filter] = users.updateOne.mock.calls[0] as [Record<string, unknown>];
    expect(filter).not.toHaveProperty('$or');
    expect(filter.email_undeliverable_cleared_at).toBeNull();
  });
});

describe('clearEmailUndeliverable', () => {
  const now = new Date('2026-11-08T03:00:00.000Z');

  function fakeUsers(modified = 1) {
    return {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: modified }),
    };
  }

  it('clears the mark on that address only, by the email index, and stamps when', async () => {
    const users = fakeUsers();

    await expect(
      clearEmailUndeliverable(
        users as never,
        ' Bounced.Member@Example.com ',
        now,
      ),
    ).resolves.toBe(1);

    expect(users.updateMany).toHaveBeenCalledWith(
      {
        email: {
          $in: ['Bounced.Member@Example.com', 'bounced.member@example.com'],
        },
        email_undeliverable_fingerprint: sha256(ADDRESS),
      },
      {
        $set: { email_undeliverable_cleared_at: now },
        $unset: {
          email_undeliverable_at: '',
          email_undeliverable_reason: '',
          email_undeliverable_fingerprint: '',
        },
      },
    );
  });

  it('one spelling when the address is already lower-case', async () => {
    const users = fakeUsers();

    await clearEmailUndeliverable(users as never, ADDRESS, now);

    const [filter] = users.updateMany.mock.calls[0] as [
      { email: { $in: string[] } },
    ];
    expect(filter.email.$in).toEqual([ADDRESS]);
  });

  it('a blank address touches nothing', async () => {
    const users = fakeUsers();

    await expect(
      clearEmailUndeliverable(users as never, '  ', now),
    ).resolves.toBe(0);
    expect(users.updateMany).not.toHaveBeenCalled();
  });
});

/**
 * #5724 review round 1, L1: marks already written need a brake that does not
 * wait for a deploy or a hand-written database unset. Fail-open: only `0`
 * turns the skip off; unset and every other value keep it on.
 */
describe('undeliverableSkipEnabled (EMAIL_UNDELIVERABLE_SKIP_ENABLED)', () => {
  it('is on when the variable is unset', () => {
    expect(undeliverableSkipEnabled({})).toBe(true);
  });

  it('is off only for 0, surrounding spaces ignored', () => {
    for (const value of ['0', ' 0', '0 ', ' 0 ']) {
      expect(
        undeliverableSkipEnabled({ EMAIL_UNDELIVERABLE_SKIP_ENABLED: value }),
      ).toBe(false);
    }
  });

  it('stays on for any other value, so a typo never turns it off', () => {
    for (const value of ['', '1', 'true', 'false', 'off', 'no', '00', 'O']) {
      expect(
        undeliverableSkipEnabled({ EMAIL_UNDELIVERABLE_SKIP_ENABLED: value }),
      ).toBe(true);
    }
  });

  it('reads process.env on every call, never at module load', () => {
    const saved = process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED;
    try {
      process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED = '0';
      expect(undeliverableSkipEnabled()).toBe(false);
      delete process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED;
      expect(undeliverableSkipEnabled()).toBe(true);
    } finally {
      if (saved === undefined) {
        delete process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED;
      } else {
        process.env.EMAIL_UNDELIVERABLE_SKIP_ENABLED = saved;
      }
    }
  });
});
