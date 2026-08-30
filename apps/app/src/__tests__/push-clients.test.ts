import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

import {
  enableNativePushNotifications,
  resolveCurrentNativePushDevice,
  refreshNativePushRegistration,
  type NativePushAdapter,
  type NativePushPermissionStatus,
} from "@mobile/push/nativePush";
import {
  decodeVapidPublicKey,
  enableWebPushNotifications,
  PUSH_SERVICE_WORKER_PATH,
  refreshWebPushRegistration,
  resolveCurrentWebPushDevice,
} from "@mobile/push/webPush";
import { handlePushSubscriptionChangeMessage } from "@mobile/push/pushSubscriptionChange";
import {
  notificationResponsePath,
  reconcileAuthenticatedPushRegistration,
} from "@mobile/push/pushLifecycle";

const EXPO_TOKEN = "ExponentPushToken[synthetic]";
const WEB_ENDPOINT = "https://fcm.googleapis.com/fcm/send/synthetic";
// 65 synthetic bytes: the length a real uncompressed P-256 point has, so the
// decoder's length check passes without embedding anyone's actual key.
const VAPID_KEY = Buffer.from(
  Uint8Array.from({ length: 65 }, (_, index) => (index * 7) % 256),
)
  .toString("base64")
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/, "");

const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const readMobileFile = (p: string) =>
  fs.readFileSync(path.join(mobileRoot, p), "utf8");

function adapter(
  overrides: Partial<NativePushAdapter> = {},
  initial: NativePushPermissionStatus = "undetermined",
) {
  const requestPermission = vi.fn(
    async (): Promise<NativePushPermissionStatus> => "granted",
  );
  const base: NativePushAdapter = {
    getPermissionStatus: async () => initial,
    requestPermission,
    getExpoPushToken: async () => EXPO_TOKEN,
  };
  const merged = { ...base, ...overrides };
  return {
    ...merged,
    requestPermission: vi.fn(merged.requestPermission),
    getExpoPushToken: vi.fn(merged.getExpoPushToken),
  };
}

describe("enableNativePushNotifications", () => {
  it("given the flag is off > then it never asks for the one-shot OS permission", async () => {
    const fake = adapter();
    const register = vi.fn(async () => true);

    await expect(
      enableNativePushNotifications({
        adapter: fake,
        platformOS: "ios",
        enabled: false,
        register,
      }),
    ).resolves.toBe("disabled");
    expect(fake.requestPermission).not.toHaveBeenCalled();
    expect(register).not.toHaveBeenCalled();
  });

  it("given web > then it refuses rather than driving the native module", async () => {
    const fake = adapter();

    await expect(
      enableNativePushNotifications({
        adapter: fake,
        platformOS: "web",
        enabled: true,
      }),
    ).resolves.toBe("unsupported-platform");
    expect(fake.requestPermission).not.toHaveBeenCalled();
  });

  it("given the permission is granted > then it registers the expo token for that platform", async () => {
    const register = vi.fn(async () => true);

    await expect(
      enableNativePushNotifications({
        adapter: adapter(),
        platformOS: "android",
        enabled: true,
        locale: "th",
        register,
      }),
    ).resolves.toBe("registered");
    expect(register).toHaveBeenCalledWith({
      transport: "expo",
      platform: "android",
      token: EXPO_TOKEN,
      locale: "th",
    });
  });

  it("given the permission was already granted > then it re-registers without asking again", async () => {
    const fake = adapter({}, "granted");
    const register = vi.fn(async () => true);

    await expect(
      enableNativePushNotifications({
        adapter: fake,
        platformOS: "ios",
        enabled: true,
        register,
      }),
    ).resolves.toBe("already-granted-registered");
    expect(fake.requestPermission).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("given the member denies > then nothing is registered", async () => {
    const register = vi.fn(async () => true);

    await expect(
      enableNativePushNotifications({
        adapter: adapter({ requestPermission: async () => "denied" }),
        platformOS: "ios",
        enabled: true,
        register,
      }),
    ).resolves.toBe("denied");
    expect(register).not.toHaveBeenCalled();
  });

  it("given no token or a failing register > then it reports failure instead of pretending", async () => {
    await expect(
      enableNativePushNotifications({
        adapter: adapter({ getExpoPushToken: async () => null }),
        platformOS: "ios",
        enabled: true,
        register: vi.fn(async () => true),
      }),
    ).resolves.toBe("failed");

    await expect(
      enableNativePushNotifications({
        adapter: adapter(),
        platformOS: "ios",
        enabled: true,
        register: vi.fn(async () => false),
      }),
    ).resolves.toBe("failed");

    await expect(
      enableNativePushNotifications({
        adapter: adapter({
          getExpoPushToken: async () => {
            throw new Error("no project id");
          },
        }),
        platformOS: "ios",
        enabled: true,
      }),
    ).resolves.toBe("failed");
  });
});

describe("refreshNativePushRegistration", () => {
  it("given the permission was never granted > then a silent refresh does not prompt", async () => {
    const fake = adapter();

    await expect(
      refreshNativePushRegistration({
        adapter: fake,
        platformOS: "ios",
        enabled: true,
        register: vi.fn(async () => true),
      }),
    ).resolves.toBe("denied");
    expect(fake.requestPermission).not.toHaveBeenCalled();
  });

  it("given an already-granted device > then it refreshes the stored token", async () => {
    const register = vi.fn(async () => true);

    await expect(
      refreshNativePushRegistration({
        adapter: adapter({}, "granted"),
        platformOS: "android",
        enabled: true,
        register,
      }),
    ).resolves.toBe("already-granted-registered");
    expect(register).toHaveBeenCalledTimes(1);
  });

  it("derives the current token after a process restart without prompting", async () => {
    const fake = adapter({}, "granted");

    await expect(
      resolveCurrentNativePushDevice({
        adapter: fake,
        platformOS: "ios",
      }),
    ).resolves.toEqual({ transport: "expo", token: EXPO_TOKEN });
    expect(fake.requestPermission).not.toHaveBeenCalled();
  });

  it("still derives the token for logout after permission was revoked", async () => {
    const fake = adapter({}, "denied");

    await expect(
      resolveCurrentNativePushDevice({
        adapter: fake,
        platformOS: "android",
      }),
    ).resolves.toEqual({ transport: "expo", token: EXPO_TOKEN });
    expect(fake.getExpoPushToken).toHaveBeenCalledTimes(1);
    expect(fake.requestPermission).not.toHaveBeenCalled();
  });
});

describe("authenticated startup reconciliation", () => {
  it("refreshes only when authenticated, enabled, and server preference is on", async () => {
    const refresh = vi.fn(async () => "registered" as const);
    const readPreference = vi.fn(async () => true);

    await expect(
      reconcileAuthenticatedPushRegistration({
        authenticated: true,
        clientEnabled: true,
        readPreference,
        refresh,
      }),
    ).resolves.toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);

    for (const args of [
      { authenticated: false, clientEnabled: true },
      { authenticated: true, clientEnabled: false },
    ]) {
      await reconcileAuthenticatedPushRegistration({
        ...args,
        readPreference,
        refresh,
      });
    }
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh when the server preference is off", async () => {
    const refresh = vi.fn(async () => "registered" as const);

    await expect(
      reconcileAuthenticatedPushRegistration({
        authenticated: true,
        clientEnabled: true,
        readPreference: async () => false,
        refresh,
      }),
    ).resolves.toBe(false);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("returns false when refresh reports a non-success outcome", async () => {
    await expect(
      reconcileAuthenticatedPushRegistration({
        authenticated: true,
        clientEnabled: true,
        readPreference: async () => true,
        refresh: async () => "failed" as const,
      }),
    ).resolves.toBe(false);
  });

  it("treats an already-granted native refresh as success", async () => {
    await expect(
      reconcileAuthenticatedPushRegistration({
        authenticated: true,
        clientEnabled: true,
        readPreference: async () => true,
        refresh: async () => "already-granted-registered" as const,
      }),
    ).resolves.toBe(true);
  });

  it("returns false and logs when the preference read throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      reconcileAuthenticatedPushRegistration({
        authenticated: true,
        clientEnabled: true,
        readPreference: async () => {
          throw new Error("net");
        },
        refresh: vi.fn(),
      }),
    ).resolves.toBe(false);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("native notification navigation", () => {
  it("accepts only in-app paths from live and cold-start responses", () => {
    const response = (path: unknown) => ({
      notification: { request: { content: { data: { path } } } },
    });

    expect(notificationResponsePath(response("/wallet"))).toBe("/wallet");
    expect(
      notificationResponsePath(response("https://evil.test/phish")),
    ).toBeNull();
    expect(notificationResponsePath(response("//evil.test/phish"))).toBeNull();
    expect(notificationResponsePath(response("\\evil.test"))).toBeNull();
  });
});

describe("decodeVapidPublicKey", () => {
  it("given a base64url key of the right length > then it decodes to 65 bytes", () => {
    expect(decodeVapidPublicKey(VAPID_KEY)).toHaveLength(65);
  });

  it("given junk or a wrong-length key > then it returns null so subscribe is never called", () => {
    expect(decodeVapidPublicKey("")).toBeNull();
    expect(decodeVapidPublicKey("not-a-key")).toBeNull();
  });
});

describe("enableWebPushNotifications", () => {
  function environment(overrides: Record<string, unknown> = {}) {
    const subscribe = vi.fn(async () => ({
      toJSON: () => ({
        endpoint: WEB_ENDPOINT,
        expirationTime: null,
        keys: { p256dh: "synthetic-p256dh", auth: "synthetic-auth" },
      }),
    }));
    const registration = {
      pushManager: { getSubscription: async () => null, subscribe },
    };
    return {
      subscribe,
      env: {
        serviceWorker: {
          register: vi.fn(async () => registration),
          ready: Promise.resolve(registration),
        },
        hasPushManager: true,
        permission: "default",
        requestPermission: vi.fn(async () => "granted"),
        ...overrides,
      },
    };
  }

  it("given the flag is off > then it never prompts", async () => {
    const { env } = environment();

    await expect(
      enableWebPushNotifications({
        environment: env as never,
        enabled: false,
        vapidPublicKey: VAPID_KEY,
      }),
    ).resolves.toBe("disabled");
    expect(env.requestPermission).not.toHaveBeenCalled();
  });

  it("given a browser without push support > then it reports unsupported", async () => {
    await expect(
      enableWebPushNotifications({
        environment: null,
        enabled: true,
        vapidPublicKey: VAPID_KEY,
      }),
    ).resolves.toBe("unsupported");

    const { env } = environment({ hasPushManager: false });
    await expect(
      enableWebPushNotifications({
        environment: env as never,
        enabled: true,
        vapidPublicKey: VAPID_KEY,
      }),
    ).resolves.toBe("unsupported");
  });

  it("given a missing or malformed VAPID key > then it fails before spending the permission", async () => {
    const { env } = environment();

    await expect(
      enableWebPushNotifications({
        environment: env as never,
        enabled: true,
        vapidPublicKey: undefined,
      }),
    ).resolves.toBe("misconfigured");
    await expect(
      enableWebPushNotifications({
        environment: env as never,
        enabled: true,
        vapidPublicKey: "junk",
      }),
    ).resolves.toBe("misconfigured");
    expect(env.requestPermission).not.toHaveBeenCalled();
  });

  it("given permission granted > then it registers the root-scoped worker and posts the subscription", async () => {
    const { env } = environment();
    const register = vi.fn(async () => true);

    await expect(
      enableWebPushNotifications({
        environment: env as never,
        enabled: true,
        vapidPublicKey: VAPID_KEY,
        locale: "vi",
        register,
      }),
    ).resolves.toBe("registered");

    expect(env.serviceWorker.register).toHaveBeenCalledWith("/sw.js");
    expect(PUSH_SERVICE_WORKER_PATH).toBe("/sw.js");
    expect(register).toHaveBeenCalledWith({
      transport: "web",
      platform: "web",
      subscription: {
        endpoint: WEB_ENDPOINT,
        expirationTime: null,
        keys: { p256dh: "synthetic-p256dh", auth: "synthetic-auth" },
      },
      locale: "vi",
    });
  });

  it("given a denied permission > then it never subscribes", async () => {
    const { env, subscribe } = environment({
      requestPermission: vi.fn(async () => "denied"),
    });

    await expect(
      enableWebPushNotifications({
        environment: env as never,
        enabled: true,
        vapidPublicKey: VAPID_KEY,
        register: vi.fn(async () => true),
      }),
    ).resolves.toBe("denied");
    expect(subscribe).not.toHaveBeenCalled();
  });

  it("given an existing subscription > then it reuses it instead of minting a second endpoint", async () => {
    const existing = {
      toJSON: () => ({
        endpoint: WEB_ENDPOINT,
        keys: { p256dh: "synthetic-p256dh", auth: "synthetic-auth" },
      }),
    };
    const subscribe = vi.fn();
    const registration = {
      pushManager: { getSubscription: async () => existing, subscribe },
    };
    const env = {
      serviceWorker: {
        register: vi.fn(async () => registration),
        ready: Promise.resolve(registration),
      },
      hasPushManager: true,
      permission: "granted",
      requestPermission: vi.fn(),
    };

    await expect(
      enableWebPushNotifications({
        environment: env as never,
        enabled: true,
        vapidPublicKey: VAPID_KEY,
        register: vi.fn(async () => true),
      }),
    ).resolves.toBe("registered");
    expect(subscribe).not.toHaveBeenCalled();
    expect(env.requestPermission).not.toHaveBeenCalled();
  });

  it("subscription refresh never prompts when permission is not already granted", async () => {
    const { env } = environment({ permission: "default" });

    await expect(
      refreshWebPushRegistration({
        environment: env as never,
        enabled: true,
        vapidPublicKey: VAPID_KEY,
      }),
    ).resolves.toBe("denied");
    expect(env.requestPermission).not.toHaveBeenCalled();
  });

  it("recreates and exposes the current subscription after a no-tab rotation", async () => {
    const { env, subscribe } = environment({ permission: "granted" });

    await expect(resolveCurrentWebPushDevice(env as never)).resolves.toBeNull();
    await expect(
      refreshWebPushRegistration({
        environment: env as never,
        enabled: true,
        vapidPublicKey: VAPID_KEY,
        register: vi.fn(async () => true),
      }),
    ).resolves.toBe("registered");
    expect(subscribe).toHaveBeenCalledTimes(1);
  });

  it("still discovers a web subscription for logout after permission was revoked", async () => {
    const subscription = {
      toJSON: () => ({
        endpoint: WEB_ENDPOINT,
        expirationTime: null,
        keys: { p256dh: "synthetic-p256dh", auth: "synthetic-auth" },
      }),
    };
    const environment = {
      permission: "denied",
      hasPushManager: true,
      requestPermission: vi.fn(),
      serviceWorker: {
        ready: Promise.resolve({
          pushManager: { getSubscription: vi.fn(async () => subscription) },
        }),
      },
    };

    await expect(
      resolveCurrentWebPushDevice(environment as never),
    ).resolves.toEqual({ transport: "web", token: WEB_ENDPOINT });
    expect(environment.requestPermission).not.toHaveBeenCalled();
  });
});

describe("push subscription change", () => {
  it("re-registers only for the exact worker message while authenticated", async () => {
    const refresh = vi.fn(async () => undefined);

    await expect(
      handlePushSubscriptionChangeMessage(
        { data: { type: "gogocash:push-subscription-change" } },
        { authenticated: true, refresh },
      ),
    ).resolves.toBe(true);
    expect(refresh).toHaveBeenCalledTimes(1);

    await expect(
      handlePushSubscriptionChangeMessage(
        { data: { type: "something-else" } },
        { authenticated: true, refresh },
      ),
    ).resolves.toBe(false);
    await expect(
      handlePushSubscriptionChangeMessage(
        { data: { type: "gogocash:push-subscription-change" } },
        { authenticated: false, refresh },
      ),
    ).resolves.toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("is mounted in the authenticated app provider tree", () => {
    const providers = readMobileFile("src/providers/AppProviders.tsx");
    const bridge = readMobileFile("src/push/PushSubscriptionChangeBridge.tsx");
    expect(providers).toContain("<PushSubscriptionChangeBridge />");
    expect(bridge).toContain("reconcileAuthenticatedPushRegistration");
    expect(bridge).toContain("readServerPushPreferenceEnabled");
    expect(bridge).toContain("void reconcile()");
  });
});

describe("web push platform boundary (source-pinned)", () => {
  // `expo-notifications` pulls expo-modules-core, which throws on web. One file
  // owns that import so the web bundle can never transitively acquire it; prose
  // mentions are fine, a real import statement is not.
  const importsNativeModule = (source: string) =>
    /\bfrom\s+["']expo-notifications["']/.test(source) ||
    /\brequire\(\s*["']expo-notifications["']/.test(source);

  it("only the adapter imports expo-notifications, so the web bundle stays clean", () => {
    const dir = path.join(mobileRoot, "src/push");
    const importers = fs
      .readdirSync(dir)
      .filter((file) => file.endsWith(".ts") || file.endsWith(".tsx"))
      .filter((file) =>
        importsNativeModule(fs.readFileSync(path.join(dir, file), "utf8")),
      );
    expect(importers).toEqual(["expoNotificationsAdapter.ts"]);
  });

  it("the web path never reaches for the native module", () => {
    const webPush = readMobileFile("src/push/webPush.ts");
    expect(importsNativeModule(webPush)).toBe(false);
    expect(webPush).not.toContain("expoNotificationsAdapter");
  });

  it("mounts notification response handling only in the native bridge", () => {
    const nativeBridge = readMobileFile(
      "src/push/PushNotificationBridge.native.tsx",
    );
    const webBridge = readMobileFile("src/push/PushNotificationBridge.web.tsx");
    expect(nativeBridge).toContain("addNotificationResponseListener");
    expect(nativeBridge).toContain("getLastNotificationResponse");
    expect(nativeBridge).toContain("addPushTokenListener");
    expect(nativeBridge).toContain("return () =>");
    expect(webBridge).not.toContain("expoNotificationsAdapter");
  });

  it("unregisters a platform-derived device before clearing the logout session", () => {
    const logout = readMobileFile("src/auth/useMobileLogout.ts");
    expect(logout).toContain("unregisterCurrentPlatformPushDevice");
    expect(
      logout.indexOf("await unregisterCurrentPlatformPushDevice()"),
    ).toBeLessThan(logout.indexOf("await clearMobileAppSession"));
  });
});

describe("service worker delivery (source-pinned)", () => {
  const worker = readMobileFile("public/sw.js");

  it("ships from public/ with the handlers web push needs", () => {
    for (const handler of [
      '"push"',
      '"notificationclick"',
      '"pushsubscriptionchange"',
    ]) {
      expect(worker).toContain(handler);
    }
    expect(worker).toContain("showNotification");
  });

  it("uses the occurrence tag without a shared fallback that collapses unrelated pushes", () => {
    expect(worker).toContain("tag: payload.tag");
    expect(worker).not.toContain(': "gogocash"');
  });

  it("has no imports, because public/ is copied verbatim with no bundling", () => {
    expect(worker).not.toMatch(/^\s*import\s/m);
    expect(worker).not.toMatch(/\brequire\(/);
    expect(worker).not.toMatch(/\bimportScripts\(/);
  });

  it("refuses absolute or protocol-relative notification targets, so a payload cannot redirect off-origin", () => {
    const source = worker.slice(
      worker.indexOf("function safeInAppPath"),
      worker.indexOf('self.addEventListener("push"'),
    );
    const safeInAppPath = new Function(
      `${source}; return safeInAppPath;`,
    )() as (value: unknown) => string;

    expect(safeInAppPath("/wallet")).toBe("/wallet");
    expect(safeInAppPath("https://evil.test/phish")).toBe("/");
    expect(safeInAppPath("//evil.test/phish")).toBe("/");
    expect(safeInAppPath("\\\\evil.test")).toBe("/");
    expect(safeInAppPath(undefined)).toBe("/");
    expect(safeInAppPath(42)).toBe("/");
  });

  it("nginx serves /sw.js uncacheable and never falls through to the SPA shell", () => {
    const conf = readMobileFile("nginx.conf.template");
    const block = conf.slice(
      conf.indexOf("location = /sw.js"),
      conf.indexOf("location = /favicon.ico"),
    );
    expect(block).toContain('Cache-Control "no-cache"');
    expect(block).toContain("try_files $uri =404");
  });
});
