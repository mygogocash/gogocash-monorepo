import {
  PUSH_DEVICE_PLATFORMS,
  PUSH_TRANSPORTS,
  normalizeUserLocale,
  type PushDevicePlatform,
  type PushTransport,
  type RegisterPushDeviceRequest,
  type RegisterPushDeviceResponse,
  type UnregisterPushDeviceRequest,
  type UnregisterPushDeviceResponse,
  type UserLocale,
  type WebPushSubscription,
} from '@gogocash/contracts';
import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import mongoose, { Model, Types } from 'mongoose';

import { refuseIfMerged } from 'src/user/merged-account-lock';
import { User } from 'src/user/schemas/user.schema';
import { PushDevice } from './schemas/push-device.schema';
import { isAllowedWebPushEndpoint } from './web-push-endpoint';

const EXACT_OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/** Mongo's duplicate-key error code. */
const DUPLICATE_KEY = 11000;

/**
 * Expo's own token format. Checked so a client that sends a raw FCM/APNs token
 * (the common integration mistake) is refused with a 400 instead of having an
 * undeliverable row stored under a valid-looking registration.
 */
const EXPO_TOKEN = /^Expo(nent)?PushToken\[[^\]\s]+\]$/;

/** Registry of one member's reachable devices. */
@Injectable()
export class PushDeviceService {
  private readonly logger = new Logger(PushDeviceService.name);

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<User>,
    @InjectModel(PushDevice.name)
    private readonly deviceModel: Model<PushDevice>,
  ) {}

  /**
   * Register or refresh one device.
   *
   * Idempotent by token: clients re-register on every cold start, so the same
   * device must refresh its row rather than accumulate duplicates that would
   * each deliver the member the same notification.
   *
   * The upsert filters on `{ token }` ALONE and `$set`s `user_id`, which is what
   * makes a sign-out/sign-in on a shared handset work. The unique index is on
   * the token, so filtering on `{ token, user_id }` instead would try to INSERT
   * a second row for a token another member already owns and die on `11000` —
   * meaning the new member would silently receive no push at all, while the
   * previous member's row stayed live. Reassignment is the correct resolution:
   * one physical device, one current owner.
   */
  async registerDevice(
    userId: string,
    request: RegisterPushDeviceRequest,
  ): Promise<RegisterPushDeviceResponse> {
    const userObjectId = await this.resolveSubject(userId);
    const transport = this.requireTransport(request.transport);
    const platform = this.requirePlatform(request.platform);
    const { token, subscription } = this.requireDeliveryIdentity(
      transport,
      request,
    );
    const locale = await this.resolveLocale(userObjectId, request.locale);

    const document = await this.upsertDevice({
      token,
      set: {
        user_id: userObjectId,
        transport,
        platform,
        locale,
        last_seen_at: new Date(),
        ...(subscription ? { subscription } : {}),
      },
      // Cleared rather than left stale: a token re-registered on the other
      // transport must not keep VAPID keys a sender could try to encrypt with.
      unset: subscription ? {} : { subscription: '' },
    });

    return { registered: true, device_id: String(document._id) };
  }

  /**
   * Drop one device, called on sign-out.
   *
   * Scoped to `{ token, user_id }`, so a caller holding a token they no longer
   * own cannot delete the current owner's registration. `unregistered: false`
   * means "there was nothing of yours to remove" and is a success, not an
   * error: sign-out must never fail because a device was already gone.
   */
  async unregisterDevice(
    userId: string,
    request: UnregisterPushDeviceRequest,
  ): Promise<UnregisterPushDeviceResponse> {
    const userObjectId = await this.resolveSubject(userId);
    const transport = this.requireTransport(request.transport);
    const token = this.requireUnregisterToken(transport, request);

    const result = await this.deviceModel.deleteOne({
      token,
      user_id: userObjectId,
    });

    return { unregistered: (result?.deletedCount ?? 0) > 0 };
  }

  /**
   * Upsert keyed on the token, retrying once on a duplicate key.
   *
   * The retry is not defensive noise. Two callers racing the same token (a
   * reinstall racing a sign-in) can both miss the existing row on the
   * `findOneAndUpdate` read and both attempt the insert; one loses on the unique
   * index. By then the row provably exists, so a second update is the correct
   * outcome — the alternative is a 500 on a routine app launch.
   */
  private async upsertDevice(args: {
    token: string;
    set: Record<string, unknown>;
    unset: Record<string, string>;
  }): Promise<{ _id: unknown }> {
    const update = mongoose.trusted({
      $set: args.set,
      ...(Object.keys(args.unset).length > 0 ? { $unset: args.unset } : {}),
    });

    try {
      const created = await this.deviceModel.findOneAndUpdate(
        { token: args.token },
        update,
        { returnDocument: 'after', upsert: true, setDefaultsOnInsert: true },
      );
      if (created) return created as { _id: unknown };
    } catch (error) {
      if ((error as { code?: number })?.code !== DUPLICATE_KEY) throw error;
      this.logger.warn(
        'Concurrent push device registration for one token; reapplying as an update.',
      );
    }

    const updated = await this.deviceModel.findOneAndUpdate(
      { token: args.token },
      update,
      { returnDocument: 'after' },
    );
    if (!updated) {
      throw new BadRequestException('Could not register this device.');
    }
    return updated as { _id: unknown };
  }

  /**
   * Pull the delivery identity out of a transport-specific body.
   *
   * Rejects a mismatch instead of storing what it was given: an `expo` row
   * carrying a VAPID subscription, or a `web` row carrying no `keys`, is a row
   * no transport can ever send to, and it would fail silently at send time
   * rather than loudly here.
   */
  private requireDeliveryIdentity(
    transport: PushTransport,
    request: RegisterPushDeviceRequest,
  ): { token: string; subscription?: WebPushSubscription } {
    if (transport === 'expo') {
      const token = String(request.token ?? '').trim();
      if (!EXPO_TOKEN.test(token)) {
        throw new BadRequestException(
          'A valid Expo push token is required for the expo transport.',
        );
      }
      return { token };
    }

    const subscription = request.subscription;
    const endpoint = String(subscription?.endpoint ?? '').trim();
    const p256dh = String(subscription?.keys?.p256dh ?? '').trim();
    const auth = String(subscription?.keys?.auth ?? '').trim();
    if (!endpoint || !p256dh || !auth) {
      throw new BadRequestException(
        'A web push subscription with an endpoint and both keys is required for the web transport.',
      );
    }
    if (!/^https:\/\//i.test(endpoint)) {
      throw new BadRequestException(
        'A web push endpoint must be an https URL.',
      );
    }
    // #5862 W-5: only a browser push service; the adapter re-checks at send.
    if (!isAllowedWebPushEndpoint(endpoint)) {
      throw new BadRequestException(
        "A web push endpoint must be on the browser's push service.",
      );
    }
    return {
      token: endpoint,
      subscription: {
        endpoint,
        ...(subscription?.expirationTime === undefined
          ? {}
          : { expirationTime: subscription.expirationTime }),
        keys: { p256dh, auth },
      },
    };
  }

  private requireUnregisterToken(
    transport: PushTransport,
    request: UnregisterPushDeviceRequest,
  ): string {
    // Same one-column identity as register: expo sends its token, web sends the
    // subscription endpoint it was stored under.
    const token = String(
      (transport === 'expo' ? request.token : request.endpoint) ?? '',
    ).trim();
    if (!token) {
      throw new BadRequestException(
        transport === 'expo'
          ? 'A push token is required to unregister an expo device.'
          : 'A subscription endpoint is required to unregister a web device.',
      );
    }
    return token;
  }

  private requireTransport(value: unknown): PushTransport {
    const transport = String(value ?? '').trim() as PushTransport;
    if (!PUSH_TRANSPORTS.includes(transport)) {
      throw new BadRequestException('Unsupported push transport');
    }
    return transport;
  }

  private requirePlatform(value: unknown): PushDevicePlatform {
    const platform = String(value ?? '').trim() as PushDevicePlatform;
    if (!PUSH_DEVICE_PLATFORMS.includes(platform)) {
      throw new BadRequestException('Unsupported push device platform');
    }
    return platform;
  }

  /**
   * Client request, then the member's stored locale, then the default.
   *
   * The client value wins because it describes the device in the member's hand;
   * `User.locale` is the account-wide fallback for a client that did not say.
   */
  private async resolveLocale(
    userObjectId: Types.ObjectId,
    requested: string | undefined,
  ): Promise<UserLocale> {
    if (typeof requested === 'string' && requested.trim().length > 0) {
      return normalizeUserLocale(requested);
    }
    const user = (await this.userModel
      .findById(userObjectId)
      .select({ locale: 1 })
      .lean()) as { locale?: string } | null;
    // `normalizeUserLocale` already resolves undefined and unshipped tags to
    // the default, so a pre-locale user document needs no branch here.
    return normalizeUserLocale(user?.locale);
  }

  /** Fail closed on anything that is not a real member id. */
  private async resolveSubject(userId: string): Promise<Types.ObjectId> {
    const trimmed = String(userId ?? '').trim();
    if (!EXACT_OBJECT_ID_HEX.test(trimmed)) {
      throw new BadRequestException('Invalid user id');
    }
    const userObjectId = new Types.ObjectId(trimmed);
    const exists = await this.userModel.exists({ _id: userObjectId });
    if (!exists) {
      throw new BadRequestException('User not found');
    }
    // #4336 push-device review L-D1: a merged (closed) account's token can
    // still pass the guard for up to 60 s after the merge. Registering then
    // would put a device back on the account the merge signed out, so both
    // writes refuse it with the merged-account 409 (MEMBER_ACCOUNT_MERGED),
    // from a raw read of the pointer, as saving a payout method does.
    await refuseIfMerged(this.userModel, userObjectId);
    return userObjectId;
  }
}
