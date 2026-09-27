import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const linking = vi.hoisted(() => ({
  url: null as string | null,
  handlers: [] as Array<(event: { url: string }) => void>,
}));

vi.mock("expo-linking", () => ({
  addEventListener: (
    _type: string,
    handler: (event: { url: string }) => void,
  ) => {
    linking.handlers.push(handler);
    return { remove: () => {} };
  },
  getLinkingURL: () => linking.url,
}));

const flags = vi.hoisted(() => ({ value: undefined as string | undefined }));

// The SDK's flags-loaded hook: the kill switch persists on every load.
const posthog = vi.hoisted(() => ({
  listeners: new Set<() => void>(),
  subscribes: 0,
}));
vi.mock("@mobile/analytics/createPostHogClient", () => ({
  posthogAnalytics: {
    onFeatureFlags: (callback: () => void) => {
      posthog.subscribes += 1;
      posthog.listeners.add(callback);
      return () => {
        posthog.listeners.delete(callback);
      };
    },
  },
}));

function loadFlags() {
  for (const listener of [...posthog.listeners]) listener();
}

vi.mock("@mobile/analytics/uiFlags", () => ({
  getUiFlag: <T extends string>(
    _key: string,
    safeDefault: T,
    allowed: readonly T[],
  ) =>
    flags.value !== undefined && allowed.includes(flags.value as T)
      ? (flags.value as T)
      : safeDefault,
}));

import {
  INTRO_STARTED_STORAGE_KEY,
  LAUNCH_REMOTE_FLAG_STORAGE_KEY,
  isDeepLinkLaunchUrl,
  markIntroStarted,
  readIntroStarted,
  readLaunchDeepLink,
  readLaunchRemoteFlag,
  readOnboardingSeenEarly,
  resetLaunchSignalsForTests,
  setLaunchSignalsStoreForTests,
  startLaunchRemoteFlagSync,
} from "@mobile/launch/launchSignals";
import {
  ONBOARDING_SEEN_STORAGE_KEY,
  setOnboardingSeenStoreForTests,
} from "@mobile/onboarding/onboardingSeen";
import {
  resetPendingDeepLinkForTests,
  subscribeEarlyDeepLinkCapture,
} from "@mobile/navigation/pendingDeepLink";

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: vi.fn(async (key: string) => data.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      data.set(key, value);
    }),
  };
}

beforeEach(() => {
  resetLaunchSignalsForTests();
  resetPendingDeepLinkForTests();
  linking.url = null;
  linking.handlers.length = 0;
  flags.value = undefined;
  posthog.listeners.clear();
  posthog.subscribes = 0;
});

afterEach(() => {
  setLaunchSignalsStoreForTests(null);
  setOnboardingSeenStoreForTests(null);
});

describe("introStarted device key", () => {
  it("uses a versioned key so a redesign can re-introduce itself", () => {
    expect(INTRO_STARTED_STORAGE_KEY).toBe("gogocash.launch.introStarted.v1");
  });

  it("given a fresh install > then reads false", async () => {
    setLaunchSignalsStoreForTests(memoryStore());
    await expect(readIntroStarted()).resolves.toBe(false);
  });

  it("given the intro started once > then every later read is true, even across a reload", async () => {
    const store = memoryStore();
    setLaunchSignalsStoreForTests(store);
    await markIntroStarted();
    expect(store.data.get(INTRO_STARTED_STORAGE_KEY)).toBe("1");

    // A reload re-evaluates the module: the device value alone must answer.
    resetLaunchSignalsForTests();
    setLaunchSignalsStoreForTests(store);
    await expect(readIntroStarted()).resolves.toBe(true);
  });

  it("given an unwritable store > then the in-memory latch still stops a replay this session", async () => {
    setLaunchSignalsStoreForTests({
      getItem: async () => null,
      setItem: async () => {
        throw new Error("quota");
      },
    });
    await expect(markIntroStarted()).resolves.toBeUndefined();
    await expect(readIntroStarted()).resolves.toBe(true);
  });

  it("given an unreadable store > then reads false (one more intro beats a broken launch)", async () => {
    setLaunchSignalsStoreForTests({
      getItem: async () => {
        throw new Error("blocked");
      },
      setItem: async () => {},
    });
    await expect(readIntroStarted()).resolves.toBe(false);
  });
});

describe("early onboarding-seen read", () => {
  it("starts the read once and shares it, without touching onboardingSeen.ts", async () => {
    const store = memoryStore({ [ONBOARDING_SEEN_STORAGE_KEY]: "1" });
    setOnboardingSeenStoreForTests(store);

    const first = readOnboardingSeenEarly();
    const second = readOnboardingSeenEarly();

    expect(second).toBe(first);
    await expect(first).resolves.toBe(true);
    expect(store.getItem).toHaveBeenCalledTimes(1);
  });
});

describe("deep-link launch detection", () => {
  it.each([
    ["gogocash://wallet", true],
    ["gogocash://shop/abc?x=1", true],
    ["https://app.gogocash.co/wallet", true],
    ["https://app.gogocash.co/?ref=ABC123", true],
    ["https://app.gogocash.co/?referral_id=u1", true],
    ["gogocash://auth/callback?code=x", true],
    ["gogocash://", false],
    ["https://app.gogocash.co/", false],
    ["https://app.gogocash.co", false],
    [
      "exp+gogocash://expo-development-client/?url=http%3A%2F%2F10.0.0.2%3A8081",
      false,
    ],
    ["exp://192.168.1.2:8081", false],
    ["not a url", false],
  ] as const)("%s > %s", (url, expected) => {
    expect(isDeepLinkLaunchUrl(url)).toBe(expected);
  });

  it("given no launch URL and nothing buffered > then not a deep link", () => {
    expect(readLaunchDeepLink()).toBe(false);
  });

  it("given the app was launched by a link > then a deep link", () => {
    linking.url = "gogocash://wallet";
    expect(readLaunchDeepLink()).toBe(true);
  });

  it("given a link delivered as an event before first render > then a deep link, and the buffer is left for DeepLinkReplay", async () => {
    subscribeEarlyDeepLinkCapture();
    for (const handler of linking.handlers)
      handler({ url: "gogocash://coupons" });

    expect(readLaunchDeepLink()).toBe(true);
    // Peek only: the replay still gets it.
    const { consumePendingDeepLink } =
      await import("@mobile/navigation/pendingDeepLink");
    expect(consumePendingDeepLink()).toBe("gogocash://coupons");
  });
});

describe("remote kill switch launch-v2", () => {
  /*
   * The overlay decides inside its first 700 ms, long before any PostHog client
   * exists (native consent is deny-all until SecureStore hydrates). So the value
   * is persisted whenever flags load, and read back from the device on the next
   * cold start: remote "off" / "minimal" applies from the next launch.
   */
  it("uses a versioned key under the launch namespace", () => {
    expect(LAUNCH_REMOTE_FLAG_STORAGE_KEY).toBe(
      "gogocash.launch.remoteFlag.v1",
    );
  });

  it("defaults to on when nothing was ever persisted (first install, no consent)", async () => {
    setLaunchSignalsStoreForTests(memoryStore());
    await expect(readLaunchRemoteFlag()).resolves.toBe("on");
  });

  it.each(["off", "minimal", "on"] as const)(
    "reads the %s the last flags load persisted",
    async (value) => {
      setLaunchSignalsStoreForTests(
        memoryStore({ [LAUNCH_REMOTE_FLAG_STORAGE_KEY]: value }),
      );
      await expect(readLaunchRemoteFlag()).resolves.toBe(value);
    },
  );

  it("ignores an unknown persisted value", async () => {
    setLaunchSignalsStoreForTests(
      memoryStore({ [LAUNCH_REMOTE_FLAG_STORAGE_KEY]: "bogus" }),
    );
    await expect(readLaunchRemoteFlag()).resolves.toBe("on");
  });

  it("given an unreadable store > then on: the kill switch never blocks launch", async () => {
    setLaunchSignalsStoreForTests({
      getItem: async () => {
        throw new Error("locked");
      },
      setItem: async () => {},
    });
    await expect(readLaunchRemoteFlag()).resolves.toBe("on");
  });

  it("persists the live value each time PostHog loads flags", async () => {
    const store = memoryStore();
    setLaunchSignalsStoreForTests(store);
    const stop = startLaunchRemoteFlagSync();

    flags.value = "off";
    loadFlags();
    await vi.waitFor(() =>
      expect(store.data.get(LAUNCH_REMOTE_FLAG_STORAGE_KEY)).toBe("off"),
    );

    flags.value = "minimal";
    loadFlags();
    await vi.waitFor(() =>
      expect(store.data.get(LAUNCH_REMOTE_FLAG_STORAGE_KEY)).toBe("minimal"),
    );

    // A flag that is removed or disabled clears the kill switch.
    flags.value = undefined;
    loadFlags();
    await vi.waitFor(() =>
      expect(store.data.get(LAUNCH_REMOTE_FLAG_STORAGE_KEY)).toBe("on"),
    );
    stop();
  });

  it("does not rewrite a value it already persisted this session", async () => {
    const store = memoryStore();
    setLaunchSignalsStoreForTests(store);
    const stop = startLaunchRemoteFlagSync();
    flags.value = "off";
    loadFlags();
    await vi.waitFor(() => expect(store.setItem).toHaveBeenCalledTimes(1));
    loadFlags();
    await Promise.resolve();
    await Promise.resolve();
    expect(store.setItem).toHaveBeenCalledTimes(1);
    stop();
  });

  it("subscribes once however often it is started, and stops cleanly", () => {
    const stop = startLaunchRemoteFlagSync();
    startLaunchRemoteFlagSync();
    expect(posthog.subscribes).toBe(1);
    expect(posthog.listeners.size).toBe(1);
    stop();
    expect(posthog.listeners.size).toBe(0);
  });

  it("given an unwritable store > then a flags load never throws", async () => {
    setLaunchSignalsStoreForTests({
      getItem: async () => null,
      setItem: async () => {
        throw new Error("quota");
      },
    });
    const stop = startLaunchRemoteFlagSync();
    flags.value = "off";
    expect(() => loadFlags()).not.toThrow();
    await Promise.resolve();
    stop();
  });
});
