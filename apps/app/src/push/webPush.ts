import {
  registerPushDevice,
  type WebPushSubscriptionPayload,
} from "@mobile/push/pushDeviceRegistry";

/**
 * Web Push enablement using the standard Push API and our own service worker.
 *
 * Deliberately independent of `expo-notifications`, which has no web support at
 * all: an installed PWA or a desktop browser can only be reached through the
 * VAPID protocol, and a shared "push" abstraction would have to guess which one
 * a client is — guessing wrong is a silently undelivered message.
 *
 * Coverage is inherently partial and that is expected, not a bug: iOS Safari
 * only delivers web push to a PWA the member has explicitly added to the home
 * screen, so a plain iOS Safari tab reports `unsupported` here.
 */
export const PUSH_SERVICE_WORKER_PATH = "/sw.js";

export type WebPushOutcome =
  | "disabled"
  | "unsupported"
  | "misconfigured"
  | "denied"
  | "registered"
  | "failed";

type PushManagerLike = {
  getSubscription(): Promise<{ toJSON(): unknown } | null>;
  subscribe(options: {
    userVisibleOnly: boolean;
    applicationServerKey: Uint8Array;
  }): Promise<{ toJSON(): unknown }>;
};

type ServiceWorkerRegistrationLike = { pushManager?: PushManagerLike };

export type WebPushEnvironment = {
  serviceWorker?: {
    register(path: string): Promise<ServiceWorkerRegistrationLike>;
    ready: Promise<ServiceWorkerRegistrationLike>;
  };
  hasPushManager: boolean;
  requestPermission(): Promise<string>;
  permission: string;
};

export type EnableWebPushArgs = {
  environment: WebPushEnvironment | null;
  /** Injected so the flag read stays in the caller and this stays testable. */
  enabled: boolean;
  /**
   * The VAPID public key. Public by design — it is the value a browser needs to
   * accept our subscription, and the PRIVATE half never leaves the server.
   */
  vapidPublicKey: string | undefined;
  locale?: string;
  register?: typeof registerPushDevice;
};

/**
 * Decode the base64url VAPID key the Push API expects as raw bytes.
 *
 * Returns `null` instead of throwing on a malformed key: a mistyped build var
 * must degrade to "web push is off" rather than crash the surface that offers
 * it.
 */
export function decodeVapidPublicKey(key: string): Uint8Array | null {
  try {
    const unpadded = key.trim().replace(/-/g, "+").replace(/_/g, "/");
    const base64 = unpadded.padEnd(
      unpadded.length + ((4 - (unpadded.length % 4)) % 4),
      "=",
    );
    const binary = atob(base64);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    // An uncompressed P-256 point is exactly 65 bytes. Anything else is not a
    // usable applicationServerKey and would fail inside subscribe().
    return bytes.length === 65 ? bytes : null;
  } catch {
    return null;
  }
}

function toSubscriptionPayload(
  value: unknown,
): WebPushSubscriptionPayload | null {
  const candidate = value as WebPushSubscriptionPayload | null;
  const endpoint = candidate?.endpoint;
  const keys = candidate?.keys;
  if (
    typeof endpoint !== "string" ||
    endpoint.length === 0 ||
    typeof keys?.p256dh !== "string" ||
    typeof keys?.auth !== "string"
  ) {
    // A subscription without both keys cannot be encrypted to, so storing it
    // would create a row that fails every send.
    return null;
  }
  return {
    endpoint,
    ...(candidate?.expirationTime === undefined
      ? {}
      : { expirationTime: candidate.expirationTime }),
    keys: { p256dh: keys.p256dh, auth: keys.auth },
  };
}

/**
 * Ask the browser for permission, subscribe, and register the subscription.
 *
 * Called from an intentional user moment. Chrome and Safari both require a user
 * gesture for the permission prompt and permanently block the origin on a
 * dismissal, so a launch-time call would burn the channel exactly as it does on
 * native.
 */
export async function enableWebPushNotifications(
  args: EnableWebPushArgs,
): Promise<WebPushOutcome> {
  if (!args.enabled) {
    return "disabled";
  }

  const environment = args.environment;
  if (!environment?.serviceWorker || !environment.hasPushManager) {
    // No service worker or no PushManager: a plain iOS Safari tab, a private
    // window, or an insecure origin.
    return "unsupported";
  }

  const applicationServerKey = args.vapidPublicKey
    ? decodeVapidPublicKey(args.vapidPublicKey)
    : null;
  if (!applicationServerKey) {
    // Distinct from `unsupported`: the browser can do this, our config cannot.
    return "misconfigured";
  }

  const register = args.register ?? registerPushDevice;

  try {
    const permission =
      environment.permission === "granted"
        ? "granted"
        : await environment.requestPermission();
    if (permission !== "granted") {
      return "denied";
    }

    await environment.serviceWorker.register(PUSH_SERVICE_WORKER_PATH);
    const registration = await environment.serviceWorker.ready;
    const pushManager = registration.pushManager;
    if (!pushManager) {
      return "unsupported";
    }

    // Reuse an existing subscription rather than resubscribing: a new
    // subscription mints a NEW endpoint, which the server stores as a second
    // device and then sends to twice.
    const existing = await pushManager.getSubscription();
    const subscription =
      existing ??
      (await pushManager.subscribe({
        // Required by Chrome, and honest: every push we send is shown to the
        // member. Silent pushes are not part of this design.
        userVisibleOnly: true,
        applicationServerKey,
      }));

    const payload = toSubscriptionPayload(subscription.toJSON());
    if (!payload) {
      return "failed";
    }

    const registered = await register({
      transport: "web",
      platform: "web",
      subscription: payload,
      ...(args.locale ? { locale: args.locale } : {}),
    });
    return registered ? "registered" : "failed";
  } catch {
    return "failed";
  }
}

/**
 * Refresh a subscription without spending the one-shot permission prompt.
 *
 * Safe for a service-worker change event: only an already-granted origin can
 * subscribe. A denied/default origin stays denied and waits for the explicit
 * Account Settings action.
 */
export async function refreshWebPushRegistration(
  args: EnableWebPushArgs,
): Promise<WebPushOutcome> {
  if (!args.enabled) return "disabled";
  if (!args.environment?.serviceWorker || !args.environment.hasPushManager) {
    return "unsupported";
  }
  if (args.environment.permission !== "granted") {
    return "denied";
  }
  return enableWebPushNotifications(args);
}

export async function resolveCurrentWebPushDevice(
  environment: WebPushEnvironment | null,
): Promise<{ transport: "web"; token: string } | null> {
  try {
    if (!environment?.serviceWorker) {
      return null;
    }
    const registration = await environment.serviceWorker.ready;
    const subscription = await registration.pushManager?.getSubscription();
    if (!subscription) return null;
    const payload = toSubscriptionPayload(subscription.toJSON());
    return payload ? { transport: "web", token: payload.endpoint } : null;
  } catch {
    return null;
  }
}

/**
 * Read the browser capabilities this module needs, or `null` off-DOM.
 *
 * Kept separate from the decision above so every branch stays assertable
 * without a real browser.
 */
export function readWebPushEnvironment(): WebPushEnvironment | null {
  if (typeof window === "undefined" || typeof navigator === "undefined") {
    return null;
  }
  const serviceWorker = navigator.serviceWorker;
  const notification = (
    window as unknown as {
      Notification?: {
        permission: string;
        requestPermission(): Promise<string>;
      };
    }
  ).Notification;
  if (!serviceWorker || !notification) {
    return null;
  }
  return {
    serviceWorker:
      serviceWorker as unknown as WebPushEnvironment["serviceWorker"],
    hasPushManager: "PushManager" in window,
    permission: notification.permission,
    requestPermission: () => notification.requestPermission(),
  };
}
