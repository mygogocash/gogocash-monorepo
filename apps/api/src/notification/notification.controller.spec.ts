import { UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';

import { NotificationController } from './notification.controller';
import type { NotificationPreferenceService } from './notification-preference.service';

const authedRequest = (sub?: string) =>
  ({ user: sub ? { sub } : undefined }) as unknown as Request;

describe('NotificationController', () => {
  const state = {
    email: { enabled: true, available: true, comingSoon: false },
    line: { enabled: false, available: false, comingSoon: true },
  };
  let preferences: {
    getPreferences: jest.Mock;
    setPreferences: jest.Mock;
  };
  let controller: NotificationController;

  beforeEach(() => {
    preferences = {
      getPreferences: jest.fn().mockResolvedValue(state),
      setPreferences: jest.fn().mockResolvedValue(state),
    };
    controller = new NotificationController(
      preferences as unknown as NotificationPreferenceService,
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

  it('PATCH preferences > given a body id > then the token subject wins (no IDOR)', async () => {
    await controller.setPreferences(
      authedRequest('64b7f0c2a1b2c3d4e5f60718'),
      // A hostile client may send anything; the DTO only carries channels and
      // the subject is taken from the verified token.
      { email: false } as never,
    );
    expect(preferences.setPreferences).toHaveBeenCalledWith(
      '64b7f0c2a1b2c3d4e5f60718',
      { email: false, line: undefined },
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
    expect(preferences.getPreferences).not.toHaveBeenCalled();
    expect(preferences.setPreferences).not.toHaveBeenCalled();
  });
});
