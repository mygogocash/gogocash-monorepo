import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { StoredMediaService } from 'src/media/stored-media.service';
import { QuestTaskActivity } from 'src/point/schemas/quest-task-activity.schema';
import { ReferralProgramme } from 'src/point/schemas/referral-programme.schema';
import { WithdrawMethod } from 'src/withdraw/schemas/withdrawMethod.schema';

import { GoGoPassAccountLifecycleService } from './gogopass-account-lifecycle.service';
import { ReferralPort } from './referral.port';
import { USER_SERVICE_AUX_PORT_PROVIDER } from './user-service-aux.mongo.adapter';
import { ReferralCodeEntry } from './schemas/referral-code-entry.schema';
import { ReferralFunnelDay } from './schemas/referral-funnel-day.schema';
import { ReferralLinkOpen } from './schemas/referral-link-open.schema';
import { ReferralVisit } from './schemas/referral-visit.schema';
import { UserMyCashback } from './schemas/user-my-cashback.schema';
import { User } from './schemas/user.schema';
import { UserAccountPort } from './user-account.port';
import { UserService } from './user.service';

const MEMBER = new Types.ObjectId('646706a00000000000000100');
const VIEW_ID = 'view-fixture';
const SEEN = new Date('2099-01-15T17:30:00.000Z');

/** A model stand-in that refuses every call: the writes must not reach it. */
function refusingModel(name: string) {
  const refuse = (method: string) => () => {
    throw new Error(`Unexpected ${name}.${method}`);
  };
  return {
    create: refuse('create'),
    find: refuse('find'),
    findOneAndUpdate: refuse('findOneAndUpdate'),
    updateMany: refuse('updateMany'),
    updateOne: refuse('updateOne'),
  };
}

/** The user lookups answer "nobody", so no invite resolves. */
function emptyUsers() {
  const nobody = {
    exec: async () => null,
    lean: () => nobody,
    select: () => nobody,
    then: (resolve: (v: unknown) => unknown) => resolve(null),
  };
  return { findById: () => nobody, findOne: () => nobody };
}

describe('UserService referral port wiring, funnel writes (#6467 Part 6)', () => {
  it('writes the link open, the visit steps, the member step and the typed code through the injected port', async () => {
    const calls: unknown[][] = [];
    const record =
      (name: string, answer?: unknown) =>
      async (...args: unknown[]) => {
        calls.push([name, ...args]);
        return answer;
      };
    const port = {
      findVisitsConvertedBy: record('findVisitsConvertedBy', [
        {
          consent_granted: true,
          converted_user_id: MEMBER,
          device: 'ios',
          last_seen_at: SEEN,
          steps_reached: ['signup_completed'],
        },
      ]),
      writeVisitStep: record('writeVisitStep', null),
      countFunnelStep: record('countFunnelStep'),
      addConvertedVisitStep: record('addConvertedVisitStep'),
      appendConsentedConvertedTrail: record('appendConsentedConvertedTrail'),
      recordLinkOpen: record('recordLinkOpen'),
      recordCodeEntry: record('recordCodeEntry'),
    };
    const module = await Test.createTestingModule({
      providers: [
        UserService,
        { provide: getModelToken(User.name), useValue: emptyUsers() },
        { provide: getModelToken(UserMyCashback.name), useValue: {} },
        { provide: getModelToken(QuestTaskActivity.name), useValue: {} },
        { provide: getModelToken(WithdrawMethod.name), useValue: {} },
        {
          provide: UserAccountPort,
          useValue: { findByIdSelect: async () => null },
        },
        { provide: StoredMediaService, useValue: {} },
        { provide: GoGoPassAccountLifecycleService, useValue: {} },
        {
          provide: getModelToken(ReferralVisit.name),
          useValue: refusingModel('visits'),
        },
        {
          provide: getModelToken(ReferralFunnelDay.name),
          useValue: refusingModel('funnel'),
        },
        {
          provide: getModelToken(ReferralLinkOpen.name),
          useValue: refusingModel('linkOpens'),
        },
        {
          provide: getModelToken(ReferralCodeEntry.name),
          useValue: refusingModel('codeEntries'),
        },
        {
          provide: getModelToken(ReferralProgramme.name),
          useValue: refusingModel('programme'),
        },
        { provide: ReferralPort, useValue: port },
        USER_SERVICE_AUX_PORT_PROVIDER,
      ],
    }).compile();
    try {
      const service = module.get(UserService);
      await service.recordReferralLinkOpen({
        value: 'K7M2QX',
        linkShape: 'ref',
        userAgent: 'Mozilla/5.0 (iPhone)',
        viewId: VIEW_ID,
      });
      await service.recordReferralStep({
        value: 'K7M2QX',
        step: 'consent_shown',
        userAgent: 'Mozilla/5.0 (iPhone)',
        viewId: VIEW_ID,
      });
      await service.recordReferralMemberStepFor(MEMBER, 'phone_verified');
      await service.nameMyInviter({
        userId: MEMBER.toHexString(),
        code: 'ZZZZZZ',
      });

      expect(calls.map(([name]) => name)).toEqual([
        'recordLinkOpen',
        'writeVisitStep',
        'countFunnelStep',
        'writeVisitStep',
        'countFunnelStep',
        'findVisitsConvertedBy',
        'addConvertedVisitStep',
        'appendConsentedConvertedTrail',
        'countFunnelStep',
        'recordCodeEntry',
      ]);
      expect(calls[0][1]).toEqual(
        expect.objectContaining({
          referral_code: 'K7M2QX',
          link_shape: 'ref',
          resolved: false,
        }),
      );
      expect(calls[1][1]).toEqual(
        expect.objectContaining({
          key: { referral_code: 'K7M2QX', view_id: VIEW_ID },
          step: 'link_opened',
        }),
      );
      expect(calls[3][1]).toEqual(
        expect.objectContaining({ step: 'consent_shown' }),
      );
      expect(calls[6].slice(1, 3)).toEqual([MEMBER, 'phone_verified']);
      expect(calls[9][1]).toEqual({
        resolved_inviter_id: null,
        source: 'named_after',
        typed: 'ZZZZZZ',
        user_id: MEMBER,
      });
    } finally {
      await module.close();
    }
  });
});
