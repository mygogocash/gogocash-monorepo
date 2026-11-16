import { Types } from 'mongoose';

import {
  CAMPAIGN_RECIPIENT_PORT_PROVIDER,
  MongoCampaignRecipientAdapter,
} from './campaign-recipient.mongo.adapter';
import { CampaignRecipientPort } from './campaign-recipient.port';

/**
 * #6400 Part 17: what the campaign recipient adapter sends, call for call,
 * checked in CI with no database. The real-MongoDB contract is
 * `campaign-recipient.port.contract.mongo.spec.ts`.
 */
const CAMPAIGN = new Types.ObjectId();
const USER = new Types.ObjectId();
const CLAIMED_AT = new Date('2026-11-16T12:00:00.000Z');

const adapterOver = (model: unknown) =>
  new MongoCampaignRecipientAdapter(model as never);

const CLAIM = {
  campaignId: CAMPAIGN,
  userId: USER,
  sendToken: 'send-1',
  claimedAt: CLAIMED_AT,
};

describe('MongoCampaignRecipientAdapter queries', () => {
  it('ensureIndexes: one createIndexes with no argument, and its failure is let out', async () => {
    const model = { createIndexes: jest.fn(async () => []) };
    await expect(adapterOver(model).ensureIndexes()).resolves.toBeUndefined();
    expect(model.createIndexes).toHaveBeenCalledTimes(1);
    expect(model.createIndexes).toHaveBeenCalledWith();

    const failure = new Error('index build failed');
    model.createIndexes.mockRejectedValueOnce(failure as never);
    await expect(adapterOver(model).ensureIndexes()).rejects.toBe(failure);
  });

  it('claimMember: one create of the row with the campaign, member, send token and the claim time given, and answers claimed', async () => {
    const model = { create: jest.fn(async () => ({})) };
    await expect(adapterOver(model).claimMember(CLAIM)).resolves.toBe(
      'claimed',
    );
    expect(model.create).toHaveBeenCalledTimes(1);
    expect((model.create.mock.calls as unknown[][])[0]).toStrictEqual([
      {
        campaign_id: CAMPAIGN,
        user_id: USER,
        send_token: 'send-1',
        claimed_at: CLAIMED_AT,
      },
    ]);
  });

  it('claimMember: a duplicate-key error (code 11000) is answered held', async () => {
    const model = {
      create: jest.fn(async () => {
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      }),
    };
    await expect(adapterOver(model).claimMember(CLAIM)).resolves.toBe('held');
    expect(model.create).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a validation error with no code', new Error('invalid')],
    [
      'another write error code',
      Object.assign(new Error('write conflict'), { code: 112 }),
    ],
    [
      'a code 11001 (not the duplicate-key code)',
      Object.assign(new Error('other'), { code: 11001 }),
    ],
    [
      'a string code "11000"',
      Object.assign(new Error('string code'), { code: '11000' }),
    ],
    [
      'a network error',
      Object.assign(new Error('closed'), { code: 'ECONNRESET' }),
    ],
  ])('claimMember: %s is thrown, not answered', async (_label, failure) => {
    const model = {
      create: jest.fn(async () => {
        throw failure;
      }),
    };
    await expect(adapterOver(model).claimMember(CLAIM)).rejects.toBe(failure);
  });

  it('claimMember: a thrown value that is not an object is thrown as it is', async () => {
    const model = {
      create: jest.fn(async () => {
        // eslint-disable-next-line @typescript-eslint/only-throw-error
        throw undefined;
      }),
    };
    await expect(adapterOver(model).claimMember(CLAIM)).rejects.toBe(undefined);
  });

  it('recordDispatch: updateOne on the campaign and the member, setting only dispatch_status when nothing else is given, and answers applied', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await expect(
      adapterOver(model).recordDispatch(CAMPAIGN, USER, { status: 'sent' }),
    ).resolves.toBe('applied');
    expect(model.updateOne).toHaveBeenCalledTimes(1);
    expect((model.updateOne.mock.calls as unknown[][])[0]).toStrictEqual([
      { campaign_id: CAMPAIGN, user_id: USER },
      { $set: { dispatch_status: 'sent' } },
    ]);
  });

  it('recordDispatch: sets push_status and email_error_kind when given', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await adapterOver(model).recordDispatch(CAMPAIGN, USER, {
      status: 'skipped',
      pushStatus: 'skipped_daily_cap',
      emailErrorKind: 'rate_limited',
    });
    expect((model.updateOne.mock.calls as unknown[][])[0]).toStrictEqual([
      { campaign_id: CAMPAIGN, user_id: USER },
      {
        $set: {
          dispatch_status: 'skipped',
          push_status: 'skipped_daily_cap',
          email_error_kind: 'rate_limited',
        },
      },
    ]);
  });

  it.each([undefined, ''])(
    'recordDispatch with push_status and email_error_kind %p: neither is a key of the $set',
    async (empty) => {
      const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
      await adapterOver(model).recordDispatch(CAMPAIGN, USER, {
        status: 'sent',
        pushStatus: empty,
        emailErrorKind: empty as never,
      });
      expect((model.updateOne.mock.calls as unknown[][])[0]).toStrictEqual([
        { campaign_id: CAMPAIGN, user_id: USER },
        { $set: { dispatch_status: 'sent' } },
      ]);
    },
  );

  it('recordDispatch: sends no upsert and no options', async () => {
    const model = { updateOne: jest.fn(async () => ({ matchedCount: 1 })) };
    await adapterOver(model).recordDispatch(CAMPAIGN, USER, { status: 'sent' });
    expect((model.updateOne.mock.calls as unknown[][])[0]).toHaveLength(2);
  });

  it('recordDispatch: answers lost when no row matched, and for an answer with no count', async () => {
    for (const answer of [{ matchedCount: 0 }, {}, undefined]) {
      const model = { updateOne: jest.fn(async () => answer) };
      await expect(
        adapterOver(model).recordDispatch(CAMPAIGN, USER, { status: 'sent' }),
      ).resolves.toBe('lost');
    }
  });

  it('never reads the clock itself: the claim time written is the one it was given', async () => {
    jest.useFakeTimers().setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
    try {
      const model = {
        create: jest.fn(async () => ({})),
        updateOne: jest.fn(async () => ({ matchedCount: 1 })),
        createIndexes: jest.fn(async () => []),
      };
      const adapter = adapterOver(model);
      await adapter.ensureIndexes();
      await adapter.claimMember(CLAIM);
      await adapter.recordDispatch(CAMPAIGN, USER, {
        status: 'sent',
        pushStatus: 'sent',
      });
      const sent = JSON.stringify([
        model.create.mock.calls,
        model.updateOne.mock.calls,
      ]);
      expect(sent).not.toContain('2030');
      expect(sent).toContain('2026-11-16T12:00:00.000Z');
    } finally {
      jest.useRealTimers();
    }
  });

  it('lets a store failure out of every method', async () => {
    const failure = new Error('store down');
    const model = {
      create: jest.fn(async () => {
        throw failure;
      }),
      updateOne: jest.fn(async () => {
        throw failure;
      }),
      createIndexes: jest.fn(async () => {
        throw failure;
      }),
    };
    const adapter = adapterOver(model);
    await expect(adapter.ensureIndexes()).rejects.toBe(failure);
    await expect(adapter.claimMember(CLAIM)).rejects.toBe(failure);
    await expect(
      adapter.recordDispatch(CAMPAIGN, USER, { status: 'sent' }),
    ).rejects.toBe(failure);
  });

  it('is provided under the port', () => {
    expect(CAMPAIGN_RECIPIENT_PORT_PROVIDER).toEqual({
      provide: CampaignRecipientPort,
      useClass: MongoCampaignRecipientAdapter,
    });
  });
});
