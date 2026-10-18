/**
 * Wire contract for push as a third transport on the existing notification
 * fan-out (`apps/api/src/notification/`). Types only, plus the two closed
 * vocabularies — no transport, no device collection, and no delivery decision
 * lives here.
 *
 * Push is a CHANNEL on `NotificationService.dispatch`, not a parallel system,
 * so its preference lives beside `email`/`line` in one preferences payload and
 * inherits the same three rules: dispatch never throws, fails closed, and is
 * at-most-once.
 */

/**
 * How a device is reached.
 *
 * Two transports, not one, because `expo-notifications` has no web support at
 * all: an installed PWA or a desktop browser can only be reached through the
 * VAPID Web Push protocol with its own service worker. A single "push"
 * transport would have to guess, and guessing wrong is a silently undelivered
 * message.
 */
export const PUSH_TRANSPORTS = ["expo", "web"] as const;

export type PushTransport = (typeof PUSH_TRANSPORTS)[number];

/** Where the registration came from. Reported by the client, never inferred. */
export const PUSH_DEVICE_PLATFORMS = ["ios", "android", "web"] as const;

export type PushDevicePlatform = (typeof PUSH_DEVICE_PLATFORMS)[number];

/**
 * A browser's VAPID subscription, exactly as `PushSubscription.toJSON()` emits
 * it. Kept verbatim because `web-push` needs the original `keys` pair to
 * encrypt a payload — a lossy re-shape here makes every web send fail.
 */
export type WebPushSubscription = {
  endpoint: string;
  /** Browser-set expiry, usually `null`. Absent on some implementations. */
  expirationTime?: number | null;
  keys: {
    p256dh: string;
    auth: string;
  };
};

/**
 * Body of `POST /notifications/devices` (register or refresh).
 *
 * `token` and `subscription` are transport-specific and mutually exclusive:
 * `expo` carries an `ExponentPushToken[...]` string, `web` carries the VAPID
 * subscription. The server must reject a body whose payload does not match its
 * declared `transport` rather than storing an unusable row.
 *
 * Registration is idempotent by token/endpoint: the same device re-registering
 * on every cold start must refresh `last_seen_at`, not accumulate duplicate
 * rows that would each send the member the same notification.
 */
export type RegisterPushDeviceRequest = {
  transport: PushTransport;
  platform: PushDevicePlatform;
  /** Required when `transport` is `expo`. */
  token?: string;
  /** Required when `transport` is `web`. */
  subscription?: WebPushSubscription;
  /**
   * Locale to render this device's notifications in. Optional — the server
   * falls back to `User.locale`, then to `DEFAULT_USER_LOCALE`.
   */
  locale?: string;
};

export type RegisterPushDeviceResponse = {
  registered: boolean;
  /** Opaque server id for the stored device row. */
  device_id: string;
};

/**
 * Body of the unregister call, sent on sign-out.
 *
 * Unregistering at sign-out is not housekeeping: a shared phone that keeps a
 * registration alive after the member signs out delivers the NEXT person's
 * balance and withdrawal notifications to the previous account's device.
 */
export type UnregisterPushDeviceRequest = {
  transport: PushTransport;
  /** The `expo` push token to drop. */
  token?: string;
  /** The `web` subscription endpoint to drop. */
  endpoint?: string;
};

export type UnregisterPushDeviceResponse = {
  unregistered: boolean;
};

/**
 * The rendered, locale-resolved notification handed to a transport.
 *
 * Every field is already a display string: the caller that owns the money
 * formatting owns the formatting, so a transport never has to pick a currency
 * symbol or a rounding rule. Same discipline as `NotificationEventVars` in the
 * API catalog.
 */
export type PushNotificationPayload = {
  title: string;
  body: string;
  /**
   * Stable opaque identity for one notification occurrence. Web clients use it
   * as the Notification `tag`, so a retry replaces only its own occurrence and
   * unrelated notifications remain visible together.
   */
  tag?: string;
  /**
   * Deep-link target inside the app, e.g. `/wallet`. A relative in-app path,
   * never an absolute URL — an absolute URL from a notification is an open
   * redirect out of the app.
   */
  path?: string;
  /** Opaque extras. Must not carry secrets or full account numbers. */
  data?: Record<string, string>;
};

/** One channel's state as a client needs to render its toggle. */
export type NotificationChannelState = {
  /** The member's stored choice. */
  enabled: boolean;
  /** False when nothing could be delivered even if enabled. */
  available: boolean;
  /** True while the channel has no transport at all. */
  comingSoon: boolean;
};

/**
 * `GET /notifications/preferences`, and the `PATCH` response.
 *
 * `push` joins `email` and `line`. Its `enabled` reports the STORED choice and
 * `available` reports whether anything could actually be delivered — the two
 * are separate on purpose, so a client never renders a toggle as "on and
 * working" while the server would send nothing.
 */
export type NotificationPreferencesResponse = {
  email: NotificationChannelState;
  line: NotificationChannelState;
  push: NotificationChannelState;
  /**
   * Promotional "GoGoCash updates" consent (stored as
   * `notificationpreferences.marketing_in_app_enabled`). Off unless the member
   * turned it on. Not a transport: it decides whether promotional campaign
   * items reach this member at all; service updates ignore it.
   *
   * Optional in the TYPE only, so clients built before it existed still
   * compile. The API always sends it, and a client must read a missing value
   * as off.
   */
  marketingInApp?: NotificationChannelState;
};

/**
 * Body of `PATCH /notifications/preferences`. Every channel is optional; the
 * subject is always the verified token, never the body.
 */
export type UpdateNotificationPreferencesRequest = {
  email?: boolean;
  line?: boolean;
  push?: boolean;
  /** Promotional "GoGoCash updates" consent. */
  marketingInApp?: boolean;
};
