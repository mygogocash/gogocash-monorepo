import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import { NotificationPreferenceService } from './notification-preference.service';
import { NotificationPreference } from './schemas/notification-preference.schema';

const USER_ID = new Types.ObjectId().toHexString();

interface Harness {
  service: NotificationPreferenceService;
  userModel: { findById: jest.Mock };
  preferenceModel: { findOne: jest.Mock; findOneAndUpdate: jest.Mock };
}

const leanOnce = <T>(value: T) => ({
  lean: jest.fn().mockResolvedValue(value),
});

async function buildHarness(overrides?: {
  user?: Record<string, unknown> | null;
  preference?: Record<string, unknown> | null;
}): Promise<Harness> {
  const user =
    overrides && 'user' in overrides
      ? overrides.user
      : { _id: USER_ID, email: 'member@example.com', email_verified: true };
  const preference =
    overrides && 'preference' in overrides ? overrides.preference : null;

  const userModel = { findById: jest.fn(() => leanOnce(user)) };
  const preferenceModel = {
    findOne: jest.fn(() => leanOnce(preference)),
    findOneAndUpdate: jest.fn(() =>
      leanOnce({ user_id: USER_ID, email_enabled: true, line_enabled: false }),
    ),
  };

  const moduleRef: TestingModule = await Test.createTestingModule({
    providers: [
      NotificationPreferenceService,
      { provide: getModelToken(User.name), useValue: userModel },
      {
        provide: getModelToken(NotificationPreference.name),
        useValue: preferenceModel,
      },
    ],
  }).compile();

  return {
    service: moduleRef.get(NotificationPreferenceService),
    userModel,
    preferenceModel,
  };
}

describe('NotificationPreferenceService.getPreferences', () => {
  it('given no stored row > then email reports disabled but available', async () => {
    const h = await buildHarness();

    const result = await h.service.getPreferences(USER_ID);

    expect(result).toEqual({
      email: { enabled: false, available: true, comingSoon: false },
      line: {
        enabled: false,
        available: false,
        comingSoon: true,
      },
    });
  });

  it('given a stored opt-in > then email reports enabled', async () => {
    const h = await buildHarness({
      preference: { user_id: USER_ID, email_enabled: true },
    });

    const result = await h.service.getPreferences(USER_ID);

    expect(result.email.enabled).toBe(true);
  });

  it('given an unverified email > then email is not available (nothing can be delivered)', async () => {
    const h = await buildHarness({
      user: {
        _id: USER_ID,
        email: 'member@example.com',
        email_verified: false,
      },
      preference: { user_id: USER_ID, email_enabled: true },
    });

    const result = await h.service.getPreferences(USER_ID);

    expect(result.email.available).toBe(false);
    // The stored choice is reported honestly; availability is the blocker.
    expect(result.email.enabled).toBe(true);
  });

  it('given an unknown user > then it rejects', async () => {
    const h = await buildHarness({ user: null });

    await expect(h.service.getPreferences(USER_ID)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('given a malformed user id > then it rejects without touching Mongo', async () => {
    const h = await buildHarness();

    await expect(h.service.getPreferences('nope')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.userModel.findById).not.toHaveBeenCalled();
  });
});

describe('NotificationPreferenceService.setPreferences', () => {
  it('given email:true > then it upserts the opt-in and returns the new state', async () => {
    const h = await buildHarness();

    const result = await h.service.setPreferences(USER_ID, { email: true });

    expect(h.preferenceModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER_ID) },
      { $set: { email_enabled: true } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
    expect(result.email.enabled).toBe(true);
  });

  it('given email:false > then it upserts the opt-out', async () => {
    const h = await buildHarness();
    h.preferenceModel.findOneAndUpdate.mockImplementation(() =>
      leanOnce({ user_id: USER_ID, email_enabled: false, line_enabled: false }),
    );

    const result = await h.service.setPreferences(USER_ID, { email: false });

    expect(h.preferenceModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER_ID) },
      { $set: { email_enabled: false } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
    expect(result.email.enabled).toBe(false);
  });

  it('given a LINE opt-in > then it is rejected while the channel has no transport', async () => {
    const h = await buildHarness();

    await expect(
      h.service.setPreferences(USER_ID, { line: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.preferenceModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given an empty patch > then it rejects rather than writing nothing silently', async () => {
    const h = await buildHarness();

    await expect(h.service.setPreferences(USER_ID, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.preferenceModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
