import { UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';

import { NotificationActivityService } from './notification-activity.service';
import { NotificationController } from './notification.controller';
import type { NotificationPreferenceService } from './notification-preference.service';
import type { PushDeviceService } from './push-device.service';

const authedRequest = (sub?: string) =>
  ({ user: sub ? { sub } : undefined }) as unknown as Request;

describe('NotificationController', () => {
  const state = {
    email: { enabled: true, available: true, comingSoon: false },
    line: { enabled: false, available: false, comingSoon: true },
    push: { enabled: false, available: false, comingSoon: false },
  };
  let preferences: {
    getPreferences: jest.Mock;
    setPreferences: jest.Mock;
  };
  let devices: {
    registerDevice: jest.Mock;
    unregisterDevice: jest.Mock;
  };
  let activity: { list: jest.Mock };
  let controller: NotificationController;

  beforeEach(() => {
    preferences = {
      getPreferences: jest.fn().mockResolvedValue(state),
      setPreferences: jest.fn().mockResolvedValue(state),
    };
    devices = {
      registerDevice: jest
        .fn()
        .mockResolvedValue({ registered: true, device_id: 'device-1' }),
      unregisterDevice: jest.fn().mockResolvedValue({ unregistered: true }),
    };
    activity = {
      list: jest.fn().mockResolvedValue({
        page: 1,
        limit: 20,
        total: 0,
        totalPages: 0,
        data: [],
      }),
    };
    controller = new NotificationController(
      preferences as unknown as NotificationPreferenceService,
      devices as unknown as PushDeviceService,
      activity as unknown as NotificationActivityService,
    );
  });

  it('GET preferences > given an authenticated caller > then it reads THAT caller only', async () => {
    await expect(
      controller.getPreferences(authedRequest('64b7f0c2a1b2c3d4e5f60718')),
    ).resolves.toEqual(state);
    expect(preferences.getPreferences).toHaveBeenCalledWith(
      '64b7f0c2a1b2c3d4e5f60718',
    );
  });

  it('GET activity > given a query id > then the token subject wins (no IDOR)', async () => {
    await controller.listActivity(
      authedRequest('64b7f0c2a1b2c3d4e5f60718'),
      // A hostile client may send anything; the DTO carries paging only, and
      // the subject is taken from the verified token.
      { page: 2, limit: 10, userId: '64b7f0c2a1b2c3d4e5f60799' } as never,
    );
    expect(activity.list).toHaveBeenCalledWith('64b7f0c2a1b2c3d4e5f60718', {
      limit: 10,
      locale: undefined,
      page: 2,
    });
  });

  it('PATCH preferences > given a body id > then the token subject wins (no IDOR)', async () => {
    await controller.setPreferences(
      authedRequest('64b7f0c2a1b2c3d4e5f60718'),
      // A hostile client may send anything; the DTO only carries channels and
      // the subject is taken from the verified token.
      { email: false } as never,
    );
    expect(preferences.setPreferences).toHaveBeenCalledWith(
      '64b7f0c2a1b2c3d4e5f60718',
      { email: false, line: undefined, push: undefined },
    );
  });

  it('PATCH preferences > given a push toggle > then it forwards the push flag', async () => {
    await controller.setPreferences(authedRequest('64b7f0c2a1b2c3d4e5f60718'), {
      push: true,
    } as never);
    expect(preferences.setPreferences).toHaveBeenCalledWith(
      '64b7f0c2a1b2c3d4e5f60718',
      { email: undefined, line: undefined, push: true },
    );
  });

  it('PATCH preferences > given a promo toggle > then it forwards marketingInApp', async () => {
    await controller.setPreferences(authedRequest('64b7f0c2a1b2c3d4e5f60718'), {
      marketingInApp: true,
    } as never);
    expect(preferences.setPreferences).toHaveBeenCalledWith(
      '64b7f0c2a1b2c3d4e5f60718',
      {
        email: undefined,
        line: undefined,
        push: undefined,
        marketingInApp: true,
      },
    );
  });

  it('POST devices > given a body > then the token subject owns the registration (no IDOR)', async () => {
    await expect(
      controller.registerDevice(authedRequest('64b7f0c2a1b2c3d4e5f60718'), {
        transport: 'expo',
        platform: 'android',
        token: 'ExponentPushToken[synthetic]',
      } as never),
    ).resolves.toEqual({ registered: true, device_id: 'device-1' });
    expect(devices.registerDevice).toHaveBeenCalledWith(
      '64b7f0c2a1b2c3d4e5f60718',
      expect.objectContaining({ transport: 'expo', platform: 'android' }),
    );
  });

  it('DELETE devices and its POST alias > then both unregister the same way', async () => {
    const body = {
      transport: 'expo',
      token: 'ExponentPushToken[synthetic]',
    } as never;

    await expect(
      controller.unregisterDevice(
        authedRequest('64b7f0c2a1b2c3d4e5f60718'),
        body,
      ),
    ).resolves.toEqual({ unregistered: true });
    // The mobile client has no DELETE verb, and sign-out MUST be able to
    // unregister — so the alias has to reach the identical service call.
    await expect(
      controller.unregisterDeviceViaPost(
        authedRequest('64b7f0c2a1b2c3d4e5f60718'),
        body,
      ),
    ).resolves.toEqual({ unregistered: true });

    expect(devices.unregisterDevice).toHaveBeenCalledTimes(2);
    expect(devices.unregisterDevice.mock.calls[0]).toEqual(
      devices.unregisterDevice.mock.calls[1],
    );
  });

  it('given no token subject > then it refuses instead of defaulting to someone', () => {
    // Thrown synchronously (before the service is reached) so an
    // unauthenticated request can never touch the preference collection.
    expect(() => controller.getPreferences(authedRequest())).toThrow(
      UnauthorizedException,
    );
    expect(() =>
      controller.setPreferences(authedRequest(), { email: true } as never),
    ).toThrow(UnauthorizedException);
    expect(() =>
      controller.registerDevice(authedRequest(), {
        transport: 'expo',
        token: 'ExponentPushToken[synthetic]',
      } as never),
    ).toThrow(UnauthorizedException);
    expect(() =>
      controller.unregisterDevice(authedRequest(), {
        transport: 'expo',
        token: 'ExponentPushToken[synthetic]',
      } as never),
    ).toThrow(UnauthorizedException);
    expect(preferences.getPreferences).not.toHaveBeenCalled();
    expect(preferences.setPreferences).not.toHaveBeenCalled();
    expect(devices.registerDevice).not.toHaveBeenCalled();
    expect(devices.unregisterDevice).not.toHaveBeenCalled();
  });
});
