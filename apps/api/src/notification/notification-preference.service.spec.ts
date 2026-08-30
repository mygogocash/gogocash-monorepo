import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import { NotificationPreferenceService } from './notification-preference.service';
import { NotificationPreference } from './schemas/notification-preference.schema';
import { PushDevice } from './schemas/push-device.schema';

const USER_ID = new Types.ObjectId().toHexString();

interface Harness {
  service: NotificationPreferenceService;
  userModel: { findById: jest.Mock };
  preferenceModel: { findOne: jest.Mock; findOneAndUpdate: jest.Mock };
  deviceModel: { exists: jest.Mock };
}

const leanOnce = <T>(value: T) => ({
  lean: jest.fn().mockResolvedValue(value),
});

async function buildHarness(overrides?: {
  user?: Record<string, unknown> | null;
  preference?: Record<string, unknown> | null;
  hasPushDevice?: boolean;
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
  const deviceModel = {
    exists: jest
      .fn()
      .mockResolvedValue(
        overrides?.hasPushDevice === false ? null : { _id: 1 },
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
      { provide: getModelToken(PushDevice.name), useValue: deviceModel },
    ],
  }).compile();

  return {
    service: moduleRef.get(NotificationPreferenceService),
    userModel,
    preferenceModel,
    deviceModel,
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
      push: {
        enabled: false,
        available: true,
        comingSoon: false,
      },
    });
  });

  it('given no stored row > then push is opted OUT, not defaulted on', async () => {
    // Fail-closed invariant: a member who has never touched the toggle has never
    // asked for push, so an absent document must read as off.
    const h = await buildHarness();

    const result = await h.service.getPreferences(USER_ID);

    expect(result.push.enabled).toBe(false);
  });

  it('given a row written before push existed > then the missing field reads as off', async () => {
    const h = await buildHarness({
      preference: { user_id: USER_ID, email_enabled: true },
    });

    const result = await h.service.getPreferences(USER_ID);

    expect(result.push.enabled).toBe(false);
  });

  it('given a stored push opt-in > then the live channel is available', async () => {
    const h = await buildHarness({
      preference: { user_id: USER_ID, push_enabled: true },
    });

    const result = await h.service.getPreferences(USER_ID);

    expect(result.push.enabled).toBe(true);
    expect(result.push.available).toBe(true);
    expect(result.push.comingSoon).toBe(false);
  });

  it('given the last device was pruned > then push remains enabled but is not available', async () => {
    const h = await buildHarness({
      preference: { user_id: USER_ID, push_enabled: true },
      hasPushDevice: false,
    });

    const result = await h.service.getPreferences(USER_ID);

    expect(result.push).toEqual({
      enabled: true,
      available: false,
      comingSoon: false,
    });
    expect(h.deviceModel.exists).toHaveBeenCalledWith({
      user_id: new Types.ObjectId(USER_ID),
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

  it('given push:true > then it stores ONLY the push flag', async () => {
    const h = await buildHarness();
    h.preferenceModel.findOneAndUpdate.mockImplementation(() =>
      leanOnce({ user_id: USER_ID, push_enabled: true }),
    );

    const result = await h.service.setPreferences(USER_ID, { push: true });

    // Crucially no `email_enabled` in the $set: a push-only patch must not
    // rewrite the email opt-in the member never mentioned.
    expect(h.preferenceModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER_ID) },
      { $set: { push_enabled: true } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
    expect(result.push.enabled).toBe(true);
  });

  it('given push:true without a registered device > then it refuses and stays opted out', async () => {
    const h = await buildHarness({ hasPushDevice: false });

    await expect(
      h.service.setPreferences(USER_ID, { push: true }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.deviceModel.exists).toHaveBeenCalledWith({
      user_id: new Types.ObjectId(USER_ID),
    });
    expect(h.preferenceModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given both channels > then both flags are written in one update', async () => {
    const h = await buildHarness();
    h.preferenceModel.findOneAndUpdate.mockImplementation(() =>
      leanOnce({ user_id: USER_ID, email_enabled: true, push_enabled: false }),
    );

    const result = await h.service.setPreferences(USER_ID, {
      email: true,
      push: false,
    });

    expect(h.preferenceModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER_ID) },
      { $set: { email_enabled: true, push_enabled: false } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
    expect(result.email.enabled).toBe(true);
    expect(result.push.enabled).toBe(false);
  });

  it('given push:false > then the opt-out is persisted', async () => {
    const h = await buildHarness();
    h.preferenceModel.findOneAndUpdate.mockImplementation(() =>
      leanOnce({ user_id: USER_ID, push_enabled: false }),
    );

    const result = await h.service.setPreferences(USER_ID, { push: false });

    expect(h.preferenceModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER_ID) },
      { $set: { push_enabled: false } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
    expect(result.push.enabled).toBe(false);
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
