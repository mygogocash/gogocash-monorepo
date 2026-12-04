import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { Types } from 'mongoose';

import { RegisterPushDeviceDto } from './dto/register-push-device.dto';
import { MongoPushDeviceAdapter } from './push-device.mongo.adapter';
import { PushDeviceService } from './push-device.service';
import { MongoNotificationMemberReadAdapter } from './notification-member-read.mongo.adapter';

const MEMBER_A = '64b7f0c2a1b2c3d4e5f60718';
const MEMBER_B = '64b7f0c2a1b2c3d4e5f60719';
const EXPO_TOKEN = 'ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]';
const WEB_ENDPOINT = 'https://fcm.googleapis.com/fcm/send/synthetic-a';
const WEB_SUBSCRIPTION = {
  endpoint: WEB_ENDPOINT,
  expirationTime: null,
  keys: { p256dh: 'synthetic-p256dh', auth: 'synthetic-auth' },
};

/**
 * Minimal in-memory stand-in for the `pushdevices` collection.
 *
 * Rows are keyed by token, which is exactly what the real unique index
 * enforces — so a test that reassigns a token here is testing the same
 * invariant production has, not a looser one.
 */
function createDeviceModel() {
  const rows = new Map<string, Record<string, unknown>>();
  return {
    rows,
    findOneAndUpdate: jest.fn(
      async (
        filter: { token: string },
        update: {
          $set: Record<string, unknown>;
          $unset?: Record<string, string>;
        },
        options: { upsert?: boolean } = {},
      ) => {
        const existing = rows.get(filter.token);
        if (!existing && !options.upsert) return null;
        const next: Record<string, unknown> = {
          _id: existing?._id ?? new Types.ObjectId(),
          ...(existing ?? {}),
          token: filter.token,
          ...update.$set,
        };
        for (const field of Object.keys(update.$unset ?? {})) {
          delete next[field];
        }
        rows.set(filter.token, next);
        // A hydrated document's `toObject()`, which the adapter reads.
        return { ...next, toObject: () => ({ ...next }) };
      },
    ),
    deleteOne: jest.fn(
      async (filter: { token: string; user_id: Types.ObjectId }) => {
        const existing = rows.get(filter.token);
        if (!existing || String(existing.user_id) !== String(filter.user_id)) {
          return { deletedCount: 0 };
        }
        rows.delete(filter.token);
        return { deletedCount: 1 };
      },
    ),
  };
}

function createUserModel(locale?: string) {
  return {
    exists: jest.fn(async () => ({ _id: new Types.ObjectId() })),
    // The merged-account read (#4336): no pointer unless a test sets one.
    findOne: jest.fn(async (): Promise<Record<string, unknown> | null> => ({
      _id: new Types.ObjectId(),
    })),
    findById: jest.fn(() => ({
      select: () => ({ lean: async () => (locale ? { locale } : {}) }),
    })),
  };
}

function build(locale?: string) {
  const deviceModel = createDeviceModel();
  const userModel = createUserModel(locale);
  const service = new PushDeviceService(
    new MongoNotificationMemberReadAdapter(userModel as never),
    new MongoPushDeviceAdapter(deviceModel as never),
  );
  return { service, deviceModel, userModel };
}

describe('RegisterPushDeviceDto locale boundary', () => {
  it('accepts a valid region-tagged locale that the service normalizes', async () => {
    const dto = plainToInstance(RegisterPushDeviceDto, {
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
      locale: 'vi-VN',
    });

    await expect(validate(dto)).resolves.toHaveLength(0);
  });

  it('rejects malformed locale tags at the HTTP boundary', async () => {
    const dto = plainToInstance(RegisterPushDeviceDto, {
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
      locale: '../vi',
    });

    await expect(validate(dto)).resolves.not.toHaveLength(0);
  });
});

describe('PushDeviceService.registerDevice', () => {
  it('given an expo device > then it stores one row keyed by the token', async () => {
    const { service, deviceModel } = build();

    await expect(
      service.registerDevice(MEMBER_A, {
        transport: 'expo',
        platform: 'android',
        token: EXPO_TOKEN,
      }),
    ).resolves.toEqual({
      registered: true,
      device_id: expect.any(String),
    });

    const row = deviceModel.rows.get(EXPO_TOKEN);
    expect(row).toMatchObject({
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
    });
    expect(String(row?.user_id)).toBe(MEMBER_A);
    expect(row?.last_seen_at).toBeInstanceOf(Date);
  });

  it('given the same device twice > then it refreshes one row instead of duplicating', async () => {
    const { service, deviceModel } = build();
    const request = {
      transport: 'expo' as const,
      platform: 'ios' as const,
      token: EXPO_TOKEN,
    };

    const first = await service.registerDevice(MEMBER_A, request);
    const second = await service.registerDevice(MEMBER_A, request);

    // A second row would deliver the member every notification twice.
    expect(deviceModel.rows.size).toBe(1);
    expect(second.device_id).toBe(first.device_id);
  });

  it('given a token another member already owns > then it reassigns the row rather than failing on the unique index', async () => {
    // The shared-handset case: member A signs out, member B signs in on the same
    // phone, and the OS hands B the SAME push token. The unique index is on the
    // token, so an insert would die on 11000 and B would silently receive no
    // push at all while A's row stayed live and reachable.
    const { service, deviceModel } = build();
    await service.registerDevice(MEMBER_A, {
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
    });

    await expect(
      service.registerDevice(MEMBER_B, {
        transport: 'expo',
        platform: 'android',
        token: EXPO_TOKEN,
      }),
    ).resolves.toMatchObject({ registered: true });

    expect(deviceModel.rows.size).toBe(1);
    expect(String(deviceModel.rows.get(EXPO_TOKEN)?.user_id)).toBe(MEMBER_B);
    // The upsert must filter on the token ALONE for the reassignment to happen.
    expect(deviceModel.findOneAndUpdate).toHaveBeenLastCalledWith(
      { token: EXPO_TOKEN },
      expect.objectContaining({
        $set: expect.objectContaining({ user_id: expect.anything() }),
      }),
      expect.objectContaining({ upsert: true }),
    );
  });

  it('given a duplicate-key error from a concurrent registration > then it reapplies as an update', async () => {
    const { service, deviceModel } = build();
    const realUpsert = deviceModel.findOneAndUpdate.getMockImplementation();
    deviceModel.findOneAndUpdate
      .mockImplementationOnce(async () => {
        // Simulate the loser of a race: another caller inserted the row between
        // this call's read and its own insert.
        deviceModel.rows.set(EXPO_TOKEN, {
          _id: new Types.ObjectId(),
          token: EXPO_TOKEN,
          user_id: new Types.ObjectId(MEMBER_A),
        });
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      })
      .mockImplementation(realUpsert as never);

    await expect(
      service.registerDevice(MEMBER_B, {
        transport: 'expo',
        platform: 'android',
        token: EXPO_TOKEN,
      }),
    ).resolves.toMatchObject({ registered: true });
    expect(String(deviceModel.rows.get(EXPO_TOKEN)?.user_id)).toBe(MEMBER_B);
  });

  it('given a web device > then the endpoint is the token and the subscription is stored verbatim', async () => {
    const { service, deviceModel } = build();

    await service.registerDevice(MEMBER_A, {
      transport: 'web',
      platform: 'web',
      subscription: WEB_SUBSCRIPTION,
    });

    const row = deviceModel.rows.get(WEB_ENDPOINT);
    expect(row?.token).toBe(WEB_ENDPOINT);
    // web-push needs the original keys pair; a lossy reshape fails every send.
    expect(row?.subscription).toEqual(WEB_SUBSCRIPTION);
  });

  it('given a token re-registered as expo > then a stale web subscription is cleared', async () => {
    const { service, deviceModel } = build();
    deviceModel.rows.set(EXPO_TOKEN, {
      _id: new Types.ObjectId(),
      token: EXPO_TOKEN,
      subscription: WEB_SUBSCRIPTION,
    });

    await service.registerDevice(MEMBER_A, {
      transport: 'expo',
      platform: 'ios',
      token: EXPO_TOKEN,
    });

    expect(deviceModel.rows.get(EXPO_TOKEN)?.subscription).toBeUndefined();
  });

  it('given a transport whose payload does not match > then it refuses instead of storing an undeliverable row', async () => {
    const { service, deviceModel } = build();

    await expect(
      service.registerDevice(MEMBER_A, {
        transport: 'expo',
        platform: 'android',
        subscription: WEB_SUBSCRIPTION,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.registerDevice(MEMBER_A, {
        transport: 'web',
        platform: 'web',
        token: EXPO_TOKEN,
      }),
    ).rejects.toThrow(BadRequestException);

    // A raw FCM/APNs token is the common integration mistake.
    await expect(
      service.registerDevice(MEMBER_A, {
        transport: 'expo',
        platform: 'android',
        token: 'fcm-raw-token',
      }),
    ).rejects.toThrow(BadRequestException);

    // A non-https push endpoint cannot be a real push service.
    await expect(
      service.registerDevice(MEMBER_A, {
        transport: 'web',
        platform: 'web',
        subscription: {
          ...WEB_SUBSCRIPTION,
          endpoint: 'http://insecure.test/x',
        },
      }),
    ).rejects.toThrow(BadRequestException);

    expect(deviceModel.rows.size).toBe(0);
  });

  /*
   * #5862 W-5: the server posts to whatever endpoint a row holds once VAPID
   * keys are set, so a member-chosen host was a blind SSRF. Only the browser
   * push services are accepted.
   */
  it.each([
    [
      'Chrome, Edge on Android, Opera, Samsung (FCM)',
      'https://fcm.googleapis.com/fcm/send/synthetic-b',
    ],
    ['Firefox', 'https://updates.push.services.mozilla.com/wpush/v2/synthetic'],
    ['Safari', 'https://web.push.apple.com/QAbc-synthetic'],
    [
      'another Apple push host',
      'https://api.push.apple.com/3/device/synthetic',
    ],
    [
      'Edge on Windows (WNS)',
      'https://wns2-par02p.notify.windows.com/w/?token=synthetic',
    ],
    [
      'an explicit :443 and capitals',
      'https://FCM.googleapis.com:443/fcm/send/synthetic-c',
    ],
  ])(
    'given a web endpoint on %s > then it is stored (#5862 W-5)',
    async (_label, endpoint) => {
      const { service, deviceModel } = build();

      await service.registerDevice(MEMBER_A, {
        transport: 'web',
        platform: 'web',
        subscription: { ...WEB_SUBSCRIPTION, endpoint },
      });

      expect(deviceModel.rows.get(endpoint)?.subscription).toMatchObject({
        endpoint,
      });
    },
  );

  it.each([
    ['an IPv4 literal', 'https://169.254.169.254/latest/meta-data'],
    ['an IPv6 literal', 'https://[::1]/push'],
    ['localhost', 'https://localhost/push'],
    ['a private host name', 'https://api.railway.internal/admin'],
    ['any other public host', 'https://attacker.example/push'],
    ['a look-alike suffix', 'https://evilpush.apple.com.example/push'],
    [
      'a host that only ends like an allowed one',
      'https://fakefcm.googleapis.com/fcm/send/x',
    ],
    ['the bare suffix', 'https://notify.windows.com/w/'],
    [
      'a name that only ends in the same letters',
      'https://evilpush.apple.com/x',
    ],
    ['another port', 'https://fcm.googleapis.com:8443/fcm/send/x'],
    [
      'credentials before the host',
      'https://fcm.googleapis.com@attacker.example/x',
    ],
    [
      'user info on an allowed host',
      'https://user:pass@fcm.googleapis.com/fcm/send/x',
    ],
    ['a trailing dot', 'https://fcm.googleapis.com./fcm/send/x'],
    ['not a URL', 'https://'],
  ])(
    'given a web endpoint on %s > then it is refused 400 and nothing is stored (#5862 W-5)',
    async (_label, endpoint) => {
      const { service, deviceModel } = build();

      await expect(
        service.registerDevice(MEMBER_A, {
          transport: 'web',
          platform: 'web',
          subscription: { ...WEB_SUBSCRIPTION, endpoint },
        }),
      ).rejects.toThrow(BadRequestException);

      expect(deviceModel.findOneAndUpdate).not.toHaveBeenCalled();
      expect(deviceModel.rows.size).toBe(0);
    },
  );

  it('given an expo token > then the web host rule does not apply (#5862 W-5)', async () => {
    const { service, deviceModel } = build();

    await service.registerDevice(MEMBER_A, {
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
    });

    expect(deviceModel.rows.get(EXPO_TOKEN)).toBeDefined();
  });

  it('given no requested locale > then it falls back to User.locale, then to the default', async () => {
    const stored = build('th');
    await stored.service.registerDevice(MEMBER_A, {
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
    });
    expect(stored.deviceModel.rows.get(EXPO_TOKEN)?.locale).toBe('th');

    const bare = build();
    await bare.service.registerDevice(MEMBER_A, {
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
    });
    expect(bare.deviceModel.rows.get(EXPO_TOKEN)?.locale).toBe('en');
  });

  it('given a requested locale > then the device value wins over the account value', async () => {
    const { service, deviceModel } = build('th');

    await service.registerDevice(MEMBER_A, {
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
      locale: 'vi-VN',
    });

    // Region-tagged tags are normalised, not rejected.
    expect(deviceModel.rows.get(EXPO_TOKEN)?.locale).toBe('vi');
  });

  it('given a bad subject or vocabulary value > then it fails closed before touching the collection', async () => {
    const { service, deviceModel } = build();

    await expect(
      service.registerDevice('not-an-object-id', {
        transport: 'expo',
        platform: 'android',
        token: EXPO_TOKEN,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.registerDevice(MEMBER_A, {
        transport: 'sms' as never,
        platform: 'android',
        token: EXPO_TOKEN,
      }),
    ).rejects.toThrow(BadRequestException);

    await expect(
      service.registerDevice(MEMBER_A, {
        transport: 'expo',
        platform: 'watch' as never,
        token: EXPO_TOKEN,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(deviceModel.findOneAndUpdate).not.toHaveBeenCalled();
  });

  it('given an unknown member > then it refuses rather than registering to nobody', async () => {
    const { service, deviceModel, userModel } = build();
    userModel.exists.mockResolvedValueOnce(null as never);

    await expect(
      service.registerDevice(MEMBER_A, {
        transport: 'expo',
        platform: 'android',
        token: EXPO_TOKEN,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(deviceModel.findOneAndUpdate).not.toHaveBeenCalled();
  });
});

/**
 * #4336 (push-device review L-D1): a merged (closed) account's token can still
 * pass the guard for up to 60 s after the merge. A cold-start re-register
 * then would put a device back on the closed account, which the merge just
 * signed out. Both writes refuse it with the merged-account 409, before they
 * touch the collection, as saving a payout method does.
 */
describe('PushDeviceService and a merged account (#4336)', () => {
  it.each([
    ['an id', new Types.ObjectId()],
    ['a malformed pointer', 'not-an-id'],
  ])(
    'given a merged account (%s) > registering is refused 409 MEMBER_ACCOUNT_MERGED and nothing is stored',
    async (_label, pointer) => {
      const { service, deviceModel, userModel } = build();
      userModel.findOne.mockResolvedValue({
        _id: new Types.ObjectId(MEMBER_A),
        merged_into_user_id: pointer,
      });

      await expect(
        service.registerDevice(MEMBER_A, {
          transport: 'expo',
          platform: 'android',
          token: EXPO_TOKEN,
        }),
      ).rejects.toMatchObject({
        status: 409,
        response: { code: 'MEMBER_ACCOUNT_MERGED' },
      });
      expect(userModel.findOne).toHaveBeenCalledWith(
        { _id: new Types.ObjectId(MEMBER_A) },
        { _id: 1, merged_into_user_id: 1 },
        { lean: true },
      );
      expect(deviceModel.findOneAndUpdate).not.toHaveBeenCalled();
    },
  );

  it('given a merged account > unregistering is refused 409 too, and nothing is deleted', async () => {
    const { service, deviceModel, userModel } = build();
    userModel.findOne.mockResolvedValue({
      _id: new Types.ObjectId(MEMBER_A),
      merged_into_user_id: new Types.ObjectId(MEMBER_B),
    });

    await expect(
      service.unregisterDevice(MEMBER_A, {
        transport: 'expo',
        token: EXPO_TOKEN,
      }),
    ).rejects.toMatchObject({
      status: 409,
      response: { code: 'MEMBER_ACCOUNT_MERGED' },
    });
    expect(deviceModel.deleteOne).not.toHaveBeenCalled();
  });

  it('given an account never merged > registering works as before', async () => {
    const { service, deviceModel } = build();

    await expect(
      service.registerDevice(MEMBER_A, {
        transport: 'expo',
        platform: 'android',
        token: EXPO_TOKEN,
      }),
    ).resolves.toMatchObject({ registered: true });
    expect(deviceModel.rows.size).toBe(1);
  });
});

describe('PushDeviceService.unregisterDevice', () => {
  it('given the owner unregisters > then the row is gone so the next member cannot receive their notifications', async () => {
    const { service, deviceModel } = build();
    await service.registerDevice(MEMBER_A, {
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
    });

    await expect(
      service.unregisterDevice(MEMBER_A, {
        transport: 'expo',
        token: EXPO_TOKEN,
      }),
    ).resolves.toEqual({ unregistered: true });
    expect(deviceModel.rows.size).toBe(0);
  });

  it('given a web device > then the endpoint identifies the row', async () => {
    const { service, deviceModel } = build();
    await service.registerDevice(MEMBER_A, {
      transport: 'web',
      platform: 'web',
      subscription: WEB_SUBSCRIPTION,
    });

    await expect(
      service.unregisterDevice(MEMBER_A, {
        transport: 'web',
        endpoint: WEB_ENDPOINT,
      }),
    ).resolves.toEqual({ unregistered: true });
    expect(deviceModel.rows.size).toBe(0);
  });

  it('given a token owned by someone else > then it deletes nothing', async () => {
    const { service, deviceModel } = build();
    await service.registerDevice(MEMBER_A, {
      transport: 'expo',
      platform: 'android',
      token: EXPO_TOKEN,
    });

    await expect(
      service.unregisterDevice(MEMBER_B, {
        transport: 'expo',
        token: EXPO_TOKEN,
      }),
    ).resolves.toEqual({ unregistered: false });
    expect(deviceModel.rows.size).toBe(1);
  });

  it('given a device already gone > then it reports false rather than failing the sign-out', async () => {
    const { service } = build();

    await expect(
      service.unregisterDevice(MEMBER_A, {
        transport: 'expo',
        token: EXPO_TOKEN,
      }),
    ).resolves.toEqual({ unregistered: false });
  });

  it('given no identifier for the declared transport > then it refuses instead of deleting broadly', async () => {
    const { service, deviceModel } = build();

    await expect(
      service.unregisterDevice(MEMBER_A, { transport: 'expo' }),
    ).rejects.toThrow(BadRequestException);
    await expect(
      service.unregisterDevice(MEMBER_A, { transport: 'web' }),
    ).rejects.toThrow(BadRequestException);
    // An expo request carrying only an endpoint is still missing its token.
    await expect(
      service.unregisterDevice(MEMBER_A, {
        transport: 'expo',
        endpoint: WEB_ENDPOINT,
      }),
    ).rejects.toThrow(BadRequestException);

    expect(deviceModel.deleteOne).not.toHaveBeenCalled();
  });
});
