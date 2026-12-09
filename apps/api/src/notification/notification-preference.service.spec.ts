import { MongoNotificationPreferenceAdapter } from './notification-preference.mongo.adapter';
import { NotificationPreferencePort } from './notification-preference.port';
import { MongoPushDeviceAdapter } from './push-device.mongo.adapter';
import { PushDevicePort } from './push-device.port';
import type { NotificationPreferencesResponse } from '@gogocash/contracts';
import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { BadRequestException } from '@nestjs/common';
import { Types } from 'mongoose';

import { User } from 'src/user/schemas/user.schema';
import { NotificationPreferenceService } from './notification-preference.service';
import { NOTIFICATION_MEMBER_READ_PORT_PROVIDER } from './notification-member-read.mongo.adapter';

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
      // #6400 Part 24a: the member reads, over the same User stand-in.
      NOTIFICATION_MEMBER_READ_PORT_PROVIDER,
      { provide: getModelToken(User.name), useValue: userModel },
      {
        provide: NotificationPreferencePort,
        useValue: new MongoNotificationPreferenceAdapter(
          preferenceModel as never,
        ),
      },
      {
        provide: PushDevicePort,
        useValue: new MongoPushDeviceAdapter(deviceModel as never),
      },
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
      marketingInApp: {
        enabled: false,
        available: true,
        comingSoon: false,
      },
    });
  });

  it('given the shared contract > then the service state is the response type', async () => {
    const h = await buildHarness();

    // Compile-time: `tsc --noEmit` covers spec files, so a field the service
    // returns but the contract does not declare (or the reverse, for required
    // fields) fails the typecheck rather than drifting silently.
    const response: NotificationPreferencesResponse =
      await h.service.getPreferences(USER_ID);

    expect(Object.keys(response).sort()).toEqual(
      ['email', 'line', 'marketingInApp', 'push'].sort(),
    );
  });

  it('given no stored row > then promotional updates are opted OUT, not defaulted on', async () => {
    // Promo consent is opt-in: a member who never answered has not agreed.
    const h = await buildHarness();

    const result = await h.service.getPreferences(USER_ID);

    expect(result.marketingInApp.enabled).toBe(false);
  });

  it('given a row written before promo consent existed > then the missing field reads as off', async () => {
    const h = await buildHarness({
      preference: { user_id: USER_ID, email_enabled: true, push_enabled: true },
    });

    const result = await h.service.getPreferences(USER_ID);

    expect(result.marketingInApp.enabled).toBe(false);
  });

  it('given a stored promo opt-in > then it reports enabled', async () => {
    const h = await buildHarness({
      preference: { user_id: USER_ID, marketing_in_app_enabled: true },
    });

    const result = await h.service.getPreferences(USER_ID);

    expect(result.marketingInApp).toEqual({
      enabled: true,
      available: true,
      comingSoon: false,
    });
  });

  it.each([
    ['a string', 'true'],
    ['a number', 1],
  ])(
    'given a stored promo value that is %s > then it is not read as consent',
    async (_label, stored) => {
      const h = await buildHarness({
        preference: { user_id: USER_ID, marketing_in_app_enabled: stored },
      });

      const result = await h.service.getPreferences(USER_ID);

      expect(result.marketingInApp.enabled).toBe(false);
    },
  );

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
});

describe('NotificationPreferenceService LINE channel', () => {
  const linkedMember = {
    _id: USER_ID,
    email: 'member@example.com',
    email_verified: true,
    id_line: 'U4af4980629f0e1f1c8b2a1d1e5c3b7a9',
  };

  const flagOn = () => {
    process.env.LINE_NOTIFY_ENABLED = '1';
    process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'synthetic-channel-token';
  };

  afterEach(() => {
    delete process.env.LINE_NOTIFY_ENABLED;
    delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
  });

  describe('flag off (today)', () => {
    it('given a linked member with a stored opt-in > then LINE still reads as coming soon', async () => {
      // The token alone (the support inbox has it) must not switch this on.
      process.env.LINE_MESSAGING_CHANNEL_TOKEN = 'synthetic-channel-token';
      const h = await buildHarness({
        user: linkedMember,
        preference: { user_id: USER_ID, line_enabled: true },
      });

      const result = await h.service.getPreferences(USER_ID);

      expect(result.line).toEqual({
        enabled: false,
        available: false,
        comingSoon: true,
      });
    });

    it('given line:true from a linked member > then it is refused exactly as today', async () => {
      const h = await buildHarness({ user: linkedMember });

      await expect(
        h.service.setPreferences(USER_ID, { line: true }),
      ).rejects.toThrow('LINE notifications are not available yet.');
      expect(h.preferenceModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given only line:false > then there is still no supported channel to write', async () => {
      const h = await buildHarness({ user: linkedMember });

      await expect(
        h.service.setPreferences(USER_ID, { line: false }),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(h.preferenceModel.findOneAndUpdate).not.toHaveBeenCalled();
    });
  });

  describe('flag on', () => {
    beforeEach(flagOn);

    it('given a linked member > then LINE is available and reports the stored choice', async () => {
      const h = await buildHarness({
        user: linkedMember,
        preference: { user_id: USER_ID, line_enabled: true },
      });

      const result = await h.service.getPreferences(USER_ID);

      expect(result.line).toEqual({
        enabled: true,
        available: true,
        comingSoon: false,
      });
    });

    it('given a member with no linked LINE account > then LINE is not available', async () => {
      const h = await buildHarness();

      const result = await h.service.getPreferences(USER_ID);

      expect(result.line).toEqual({
        enabled: false,
        available: false,
        comingSoon: false,
      });
    });

    it('given line:true from a linked member > then the opt-in is stored', async () => {
      const h = await buildHarness({ user: linkedMember });
      h.preferenceModel.findOneAndUpdate.mockImplementation(() =>
        leanOnce({ user_id: USER_ID, line_enabled: true }),
      );

      const result = await h.service.setPreferences(USER_ID, { line: true });

      expect(h.preferenceModel.findOneAndUpdate).toHaveBeenCalledWith(
        { user_id: new Types.ObjectId(USER_ID) },
        { $set: { line_enabled: true } },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
      );
      expect(result.line).toEqual({
        enabled: true,
        available: true,
        comingSoon: false,
      });
    });

    it('given line:true from a member with no linked LINE account > then it is refused', async () => {
      const h = await buildHarness();

      await expect(
        h.service.setPreferences(USER_ID, { line: true }),
      ).rejects.toThrow('Link your LINE account');
      expect(h.preferenceModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given line:true while no Messaging API token is configured > then it is refused', async () => {
      delete process.env.LINE_MESSAGING_CHANNEL_TOKEN;
      const h = await buildHarness({ user: linkedMember });

      await expect(
        h.service.setPreferences(USER_ID, { line: true }),
      ).rejects.toThrow('LINE notifications are not available yet.');
      expect(h.preferenceModel.findOneAndUpdate).not.toHaveBeenCalled();
    });

    it('given line:false > then the opt-out is stored, even without a linked account', async () => {
      // Turning a channel off is always allowed.
      const h = await buildHarness();
      h.preferenceModel.findOneAndUpdate.mockImplementation(() =>
        leanOnce({ user_id: USER_ID, line_enabled: false }),
      );

      await h.service.setPreferences(USER_ID, { line: false });

      expect(h.preferenceModel.findOneAndUpdate).toHaveBeenCalledWith(
        { user_id: new Types.ObjectId(USER_ID) },
        { $set: { line_enabled: false } },
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
      );
    });

    it('given a blank LINE id > then it does not count as linked', async () => {
      const h = await buildHarness({
        user: { ...linkedMember, id_line: '  ' },
      });

      await expect(
        h.service.setPreferences(USER_ID, { line: true }),
      ).rejects.toThrow('Link your LINE account');
    });
  });

  it('given marketingInApp:true > then it stores ONLY the promo flag, under the field campaigns read', async () => {
    const h = await buildHarness();
    h.preferenceModel.findOneAndUpdate.mockImplementation(() =>
      leanOnce({ user_id: USER_ID, marketing_in_app_enabled: true }),
    );

    const result = await h.service.setPreferences(USER_ID, {
      marketingInApp: true,
    });

    // `marketing_in_app_enabled` is the exact field the campaign drain and the
    // send preview already filter on, so writing it is all it takes for
    // promotional delivery to honour the choice; no campaign code changes.
    expect(h.preferenceModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER_ID) },
      { $set: { marketing_in_app_enabled: true } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
    expect(result.marketingInApp.enabled).toBe(true);
  });

  it('given marketingInApp:false > then the withdrawal of consent is persisted', async () => {
    const h = await buildHarness();
    h.preferenceModel.findOneAndUpdate.mockImplementation(() =>
      leanOnce({ user_id: USER_ID, marketing_in_app_enabled: false }),
    );

    const result = await h.service.setPreferences(USER_ID, {
      marketingInApp: false,
    });

    expect(h.preferenceModel.findOneAndUpdate).toHaveBeenCalledWith(
      { user_id: new Types.ObjectId(USER_ID) },
      { $set: { marketing_in_app_enabled: false } },
      { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
    );
    expect(result.marketingInApp.enabled).toBe(false);
  });

  it('given marketingInApp:null > then nothing is stored for it', async () => {
    const h = await buildHarness();

    await expect(
      h.service.setPreferences(USER_ID, {
        marketingInApp: null as unknown as boolean,
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(h.preferenceModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given a push-only patch > then the promo field is not written at all', async () => {
    const h = await buildHarness();
    h.preferenceModel.findOneAndUpdate.mockImplementation(() =>
      leanOnce({ user_id: USER_ID, push_enabled: true }),
    );

    await h.service.setPreferences(USER_ID, { push: true });

    // Not even as `false`: in PROMO_UPDATES_CONSENT_MODE=opt_out a stored
    // `false` means "this member said no", which they never did.
    const [, update] = h.preferenceModel.findOneAndUpdate.mock.calls[0];
    expect(update.$set).not.toHaveProperty('marketing_in_app_enabled');
  });

  it('given an empty patch > then it rejects rather than writing nothing silently', async () => {
    const h = await buildHarness();

    await expect(h.service.setPreferences(USER_ID, {})).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(h.preferenceModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});
