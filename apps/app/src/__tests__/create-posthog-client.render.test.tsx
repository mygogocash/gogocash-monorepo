import { afterEach, describe, expect, it, vi } from "vitest";

// Crash-resilience + teardown contract for the NATIVE analytics client.
// On web, posthog-react-native's constructor threw synchronously when no
// storage module was installed — which unmounted the entire React root on
// beta.gogocash.co (blank screen, 2026-07-19). The dual-SDK split keeps that
// constructor out of the web bundle; these tests exercise the native path
// explicitly via createPostHogClient.native.
//
// Under vitest.render.config.ts, posthog-react-native is the spy-able stub
// (PostHog class records calls; usePostHog() still returns undefined).

type StubPostHog = {
  apiKey: string;
  options: unknown;
  calls: Array<{ method: string; args: unknown[] }>;
  resetInstances: () => void;
  instances: StubPostHog[];
  lastInstance: StubPostHog | null;
  notifyFeatureFlags: () => void;
};

async function loadNativeFactory() {
  const stub = await import("posthog-react-native");
  const PostHog = stub.PostHog as unknown as {
    new (apiKey: string, options?: unknown): StubPostHog;
    resetInstances: () => void;
    instances: StubPostHog[];
    lastInstance: StubPostHog | null;
  };
  PostHog.resetInstances();
  const mod = await import("@mobile/analytics/createPostHogClient.native");
  return { PostHog, ...mod };
}

afterEach(() => {
  vi.resetModules();
  vi.restoreAllMocks();
  vi.doUnmock("posthog-react-native");
  vi.doUnmock("posthog-js");
});

describe("createPostHogClient (native)", () => {
  it("given the stub library with consent > then constructs a live stub client (never throws)", async () => {
    const { createPostHogClient, noOpPostHogClient, PostHog } =
      await loadNativeFactory();

    let client: unknown;
    expect(() => {
      client = createPostHogClient(
        {
          posthogKey: "phc_test_key",
          posthogHost: "https://us.i.posthog.com",
        },
        // Consent granted so construction is actually attempted — the PDPA gate
        // would otherwise short-circuit to the no-op client before the library
        // is touched, and this test is about the crash-resilience contract.
        { analyticsConsentGranted: true },
      );
    }).not.toThrow();

    const c = client as { capture: unknown; identify: unknown; reset: unknown };
    expect(typeof c.capture).toBe("function");
    expect(typeof c.identify).toBe("function");
    expect(typeof c.reset).toBe("function");
    expect(client).not.toBe(noOpPostHogClient);
    expect(PostHog.instances).toHaveLength(1);
    expect(PostHog.lastInstance?.apiKey).toBe("phc_test_key");
  });

  // PH-2.4: automatic lifecycle events stay off because AppLifecycleTracker is
  // the typed source. PH-4.2 uses reactive UI flags, so preload remains enabled;
  // batching is explicit for mobile radio efficiency.
  it("uses the reviewed launch-safe native SDK options", async () => {
    const { createPostHogClient, PostHog } = await loadNativeFactory();

    createPostHogClient(
      { posthogKey: "phc_test_key" },
      { analyticsConsentGranted: true },
    );

    expect(PostHog.lastInstance?.options).toMatchObject({
      captureAppLifecycleEvents: false,
      preloadFeatureFlags: true,
      flushAt: 20,
      flushInterval: 30_000,
    });
  });

  it("given the PostHog constructor throws > then falls back to the no-op client and warns", async () => {
    vi.doMock("posthog-react-native", () => ({
      PostHog: class {
        constructor() {
          throw new Error(
            "PostHog: No storage available. Please install expo-file-system or react-native-async-storage OR implement a custom storage provider.",
          );
        }
      },
      PostHogProvider: ({ children }: { children?: unknown }) => children,
      usePostHog: () => undefined,
    }));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.resetModules();
    const { createPostHogClient, noOpPostHogClient } =
      await import("@mobile/analytics/createPostHogClient.native");

    const client = createPostHogClient(
      { posthogKey: "phc_test_key" },
      { analyticsConsentGranted: true },
    );

    expect(client).toBe(noOpPostHogClient);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("PostHog"),
      expect.anything(),
    );
  });

  // PDPA: a configured key must NOT be enough to start tracking — analytics may
  // only initialize after the visitor has explicitly consented. Fail closed.
  it("given a key but NO analytics consent > then returns the no-op client without touching the library", async () => {
    const { createPostHogClient, noOpPostHogClient, PostHog } =
      await loadNativeFactory();

    // Omitted flag (the pre-consent default) and an explicit denial both no-op.
    expect(createPostHogClient({ posthogKey: "phc_test_key" })).toBe(
      noOpPostHogClient,
    );
    expect(
      createPostHogClient(
        { posthogKey: "phc_test_key" },
        { analyticsConsentGranted: false },
      ),
    ).toBe(noOpPostHogClient);
    expect(PostHog.instances).toHaveLength(0);
  });

  it("given no key configured > then returns the shared no-op client", async () => {
    const { createPostHogClient, noOpPostHogClient } =
      await loadNativeFactory();

    expect(createPostHogClient(null)).toBe(noOpPostHogClient);
    expect(createPostHogClient({ posthogKey: "" })).toBe(noOpPostHogClient);
  });

  it("binds a pre-consent flag subscription after native consent is granted", async () => {
    const { createPostHogClient, posthogAnalytics, PostHog } =
      await loadNativeFactory();
    const callback = vi.fn();
    const unsubscribe = posthogAnalytics.onFeatureFlags(callback);

    createPostHogClient(
      { posthogKey: "phc_deferred_native" },
      { analyticsConsentGranted: false },
    );
    expect(PostHog.instances).toHaveLength(0);

    posthogAnalytics.setConsent(true);
    expect(PostHog.lastInstance).toBeTruthy();
    PostHog.lastInstance?.notifyFeatureFlags();
    expect(callback).toHaveBeenCalledTimes(1);

    unsubscribe();
    PostHog.lastInstance?.notifyFeatureFlags();
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it("no-op client methods are safe to call", async () => {
    const { noOpPostHogClient } = await loadNativeFactory();
    const c = noOpPostHogClient as unknown as {
      capture: (e: string) => void;
      identify: (id: string) => void;
      reset: () => void;
    };
    expect(() => {
      c.capture("evt");
      c.identify("user");
      c.reset();
    }).not.toThrow();
  });

  it("given consent is withdrawn > then tears down with reset→optOut→shutdown and never flush", async () => {
    const { createPostHogClient, noOpPostHogClient, PostHog } =
      await loadNativeFactory();
    const { getRegisteredAnalyticsAdapter } =
      await import("@mobile/analytics/adapters");

    const live = createPostHogClient(
      { posthogKey: "phc_stub", posthogHost: "https://ph.example" },
      { analyticsConsentGranted: true },
    );
    expect(live).not.toBe(noOpPostHogClient);
    expect(PostHog.lastInstance).toBeTruthy();
    expect(getRegisteredAnalyticsAdapter("PH")).toBeDefined();

    const instance = PostHog.lastInstance!;
    const withdrawn = createPostHogClient(
      { posthogKey: "phc_stub", posthogHost: "https://ph.example" },
      { analyticsConsentGranted: false },
    );

    expect(withdrawn).toBe(noOpPostHogClient);
    expect(getRegisteredAnalyticsAdapter("PH")).toBeUndefined();

    const methods = instance.calls.map((c) => c.method);
    expect(methods).not.toContain("flush");
    expect(methods).toContain("reset");
    expect(methods).toContain("optOut");
    expect(methods).toContain("shutdown");
    expect(methods.indexOf("reset")).toBeLessThan(methods.indexOf("optOut"));
    expect(methods.indexOf("optOut")).toBeLessThan(methods.indexOf("shutdown"));
    expect(instance.calls).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          method: "setPersistedProperty",
          args: ["queue", null],
        }),
        expect.objectContaining({
          method: "shutdown",
          args: [30_000],
        }),
      ]),
    );
  });

  it("getSurveys > given the live GoGoTrack survey URL gate > then strips url and inactive targeting flag", async () => {
    const { createPostHogClient, getNativePostHogVendor, PostHog } =
      await loadNativeFactory();

    createPostHogClient(
      { posthogKey: "phc_survey" },
      { analyticsConsentGranted: true },
    );

    expect(getNativePostHogVendor()).toBe(PostHog.lastInstance);

    const liveId = "019fa665-c63f-0000-a955-e012699b581c";
    const instance = PostHog.lastInstance as StubPostHog & {
      surveysToReturn: unknown[];
      getSurveys: () => Promise<unknown>;
    };
    instance.surveysToReturn = [
      {
        id: liveId,
        conditions: { url: "gototrack", urlMatchType: "icontains" },
        internal_targeting_flag_key: "survey-targeting-90cda3722f-custom",
        feature_flag_keys: [
          {
            key: "internal_targeting_flag_key",
            value: "survey-targeting-90cda3722f-custom",
          },
        ],
      },
      { id: "other", conditions: { url: "keep-me" } },
    ];

    const surveys = (await instance.getSurveys()) as Array<{
      id: string;
      conditions?: { url?: string };
      internal_targeting_flag_key?: string | null;
      feature_flag_keys?: Array<{ key?: string; value?: string | null }>;
    }>;

    expect(surveys[0]?.id).toBe(liveId);
    expect(surveys[0]?.conditions?.url).toBeUndefined();
    expect(surveys[0]?.internal_targeting_flag_key).toBeNull();
    expect(
      surveys[0]?.feature_flag_keys?.find(
        (entry) => entry.key === "internal_targeting_flag_key",
      )?.value,
    ).toBeNull();
    expect(surveys[1]).toEqual({ id: "other", conditions: { url: "keep-me" } });
  });
});

describe("createPostHogClient (web / posthog-js)", () => {
  async function loadWebFactory() {
    vi.resetModules();
    const stub = await import("posthog-js");
    const posthog = (
      stub as unknown as {
        default: {
          __reset: () => void;
          __getState: () => {
            initialized: boolean;
            optedOut: boolean;
            calls: Array<{ method: string; args: unknown[] }>;
            options: unknown;
          };
          __notifyFeatureFlags: () => void;
          __setProperty: (name: string, value: unknown) => void;
          get_property: (name: string) => unknown;
          init: (...args: unknown[]) => void;
        };
      }
    ).default;
    posthog.__reset();
    const mod = await import("@mobile/analytics/createPostHogClient.web");
    return { posthog, ...mod };
  }

  it("given consent + key > then inits posthog-js with privacy-first defaults", async () => {
    const { createPostHogClient, noOpPostHogClient, posthog } =
      await loadWebFactory();

    const client = createPostHogClient(
      { posthogKey: "phc_web", posthogHost: "https://us.i.posthog.com" },
      { analyticsConsentGranted: true },
    );

    expect(client).not.toBe(noOpPostHogClient);
    const state = posthog.__getState();
    expect(state.initialized).toBe(true);
    expect(state.options).toEqual(
      expect.objectContaining({
        api_host: "/ingest",
        ui_host: "https://us.posthog.com",
        autocapture: {
          dom_event_allowlist: ["click"],
          capture_copied_text: false,
        },
        capture_pageview: false,
        capture_pageleave: true,
        capture_heatmaps: true,
        disable_capture_url_hashes: true,
        rageclick: true,
        opt_out_capturing_by_default: true,
        person_profiles: "identified_only",
        opt_in_site_apps: true,
        disable_surveys: false,
        disable_conversations: true,
        disable_session_recording: true,
        logs: expect.objectContaining({
          serviceName: "gogocash-app",
          captureConsoleLogs: true,
        }),
        session_recording: expect.objectContaining({
          maskAllInputs: true,
          maskTextSelector: "*",
          blockSelector: '[data-ph-block="true"]',
          collectFonts: false,
          recordHeaders: false,
          recordBody: false,
        }),
      }),
    );
    expect(state.calls.map((c) => c.method)).toContain("opt_in_capturing");
    expect(state.options).toEqual(
      expect.objectContaining({
        before_send: expect.any(Function),
      }),
    );
  });

  it("given consent already granted > then opt_in_capturing only on false→true transition", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    const config = { posthogKey: "phc_web" };

    createPostHogClient(config, { analyticsConsentGranted: true });
    createPostHogClient(config, { analyticsConsentGranted: true });

    const optIns = posthog
      .__getState()
      .calls.filter((c) => c.method === "opt_in_capturing");
    expect(optIns).toHaveLength(1);

    createPostHogClient(config, { analyticsConsentGranted: false });
    createPostHogClient(config, { analyticsConsentGranted: true });

    const optInsAfterRegrant = posthog
      .__getState()
      .calls.filter((c) => c.method === "opt_in_capturing");
    expect(optInsAfterRegrant).toHaveLength(2);
  });

  it("before_send > suppresses vendor $opt_in events", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient(
      { posthogKey: "phc_web" },
      { analyticsConsentGranted: true },
    );

    const options = posthog.__getState().options as {
      before_send?: (event: { event: string }) => unknown;
    };
    expect(options.before_send).toBeTypeOf("function");
    expect(options.before_send?.({ event: "$opt_in" })).toBeNull();
    expect(options.before_send?.({ event: "page_view" })).toEqual({
      event: "page_view",
    });
  });

  it("logs.beforeSend > keeps the line on a chat-link address, with the link scrubbed from url.full and the body", async () => {
    // PostHog Logs copies the record's own attributes over the url.full it stamps
    // from the live address, so the hook stamps a scrubbed url.full on each line.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const id = "6512a1b2c3d4e5f6a7b8c9d0";
    const before = window.location.href;
    const origin = window.location.origin;
    try {
      window.history.replaceState(null, "", `/wallet/support?src=partner_x&context=missing_order:${id}`);
      expect(beforeSend?.({ body: "thread poll failed" })).toEqual({
        body: "thread poll failed",
        attributes: { "url.full": `${origin}/wallet/support` },
      });
      window.history.replaceState(null, "", "/wallet?src=Somebody%20Else");
      expect(beforeSend?.({ body: "hub poll failed" })).toEqual({
        body: "hub poll failed",
        attributes: { "url.full": `${origin}/wallet` },
      });

      // A mapped src: the line is kept, and the chat link in its body and attributes is scrubbed.
      window.history.replaceState(null, "", "/wallet/support?src=line_rich_menu");
      expect(
        beforeSend?.({
          body: `GET /wallet/support?context=missing_order:${id} failed`,
          attributes: { href: `/login?callbackUrl=%2Fwallet%2Fsupport%3Fcontext%3Dwithdrawal%3A${id}`, n: 1 },
        }),
      ).toEqual({
        body: "GET /wallet/support failed",
        attributes: {
          href: "/login?callbackUrl=%2Fwallet%2Fsupport",
          n: 1,
          "url.full": `${origin}/wallet/support?src=line_rich_menu`,
        },
      });
      window.history.replaceState(null, "", "/shops?src=home");
      expect(beforeSend?.({ body: "ok" })).toEqual({
        body: "ok",
        attributes: { "url.full": `${origin}/shops?src=home` },
      });
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > keeps the line on a Telegram sign-in address and stamps url.full without its query params or fragment", async () => {
    // Telegram Mini Apps keep the signed sign-in data in the fragment, and an invite
    // link keeps the inviter's id in the query. Neither may reach url.full.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const before = window.location.href;
    const origin = window.location.origin;
    try {
      window.history.replaceState(null, "", "/home?tgWebAppData=x&referral_id=1#frag");
      const kept = beforeSend?.({ body: "sign-in poll failed" });
      expect(kept).not.toBeNull();
      expect(kept?.attributes?.["url.full"]).toBe(`${origin}/home`);
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > keeps the line on a fragment-only address and stamps url.full without the fragment", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const before = window.location.href;
    const origin = window.location.origin;
    try {
      window.history.replaceState(null, "", "/home#section");
      const kept = beforeSend?.({ body: "section poll failed" });
      expect(kept).not.toBeNull();
      expect(kept?.attributes?.["url.full"]).toBe(`${origin}/home`);
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > drops a line whose body carries the Telegram sign-in data, on a Mini App launch address", async () => {
    // A console line that prints location.href or location.hash from any script on
    // the page would otherwise ship the signed sign-in payload in its body.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const before = window.location.href;
    try {
      window.history.replaceState(null, "", "/home#tgWebAppData=abc");
      expect(beforeSend?.({ body: "launch params tgWebAppData=abc" })).toBeNull();
      expect(beforeSend?.({ body: "opened #tgWebAppData=abc" })).toBeNull();
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > drops a line with a string attribute that carries the Telegram sign-in data, at any depth", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const before = window.location.href;
    try {
      window.history.replaceState(null, "", "/home#tgWebAppData=abc");
      expect(
        beforeSend?.({ body: "poll failed", attributes: { detail: "tgWebAppData=abc" } }),
      ).toBeNull();
      expect(
        beforeSend?.({
          body: "poll failed",
          attributes: { request: { query: ["tgWebAppData=abc"] } },
        }),
      ).toBeNull();
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > keeps an ordinary line on a Mini App address, with the fragment out of url.full", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const before = window.location.href;
    const origin = window.location.origin;
    try {
      window.history.replaceState(null, "", "/home#tgWebAppData=abc");
      expect(beforeSend?.({ body: "poll failed" })).toEqual({
        body: "poll failed",
        attributes: { "url.full": `${origin}/home` },
      });
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > keeps a line whose body names an ordinary anchor", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const before = window.location.href;
    const origin = window.location.origin;
    try {
      window.history.replaceState(null, "", "/home#section");
      expect(beforeSend?.({ body: "jumped to #section" })).toEqual({
        body: "jumped to #section",
        attributes: { "url.full": `${origin}/home` },
      });
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > stamps url.full without the Firebase password-reset code", async () => {
    // A password-reset link keeps its oobCode in the query, and PostHog Logs stamps
    // the page URL on every line it keeps.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const before = window.location.href;
    const origin = window.location.origin;
    try {
      window.history.replaceState(null, "", "/auth/action?mode=resetPassword&oobCode=CODE-1&lang=en");
      expect(beforeSend?.({ body: "reset link opened" })).toEqual({
        body: "reset link opened",
        attributes: { "url.full": `${origin}/auth/action?mode=resetPassword&lang=en` },
      });
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > drops a line whose body is raw Telegram initData, with auth_date and a 64-hex hash", async () => {
    // initData is the signed sign-in payload without the tgWebAppData key, so a line
    // that prints it would pass the key check.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const initData = `query_id=AAH1&user=%7B%22id%22%3A1%7D&auth_date=1730000000&hash=${"0123456789abcdef".repeat(4)}`;
    const before = window.location.href;
    try {
      window.history.replaceState(null, "", "/home");
      expect(beforeSend?.({ body: initData })).toBeNull();
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > drops a line whose string attribute is raw Telegram initData", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const initData = `query_id=AAH1&user=%7B%22id%22%3A1%7D&auth_date=1730000000&hash=${"0123456789abcdef".repeat(4)}`;
    const before = window.location.href;
    try {
      window.history.replaceState(null, "", "/home");
      expect(beforeSend?.({ body: "poll failed", attributes: { detail: initData } })).toBeNull();
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > keeps a line that mentions auth_date without a hash", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const before = window.location.href;
    const origin = window.location.origin;
    try {
      window.history.replaceState(null, "", "/home");
      expect(beforeSend?.({ body: "token issued at auth_date=1730000000" })).toEqual({
        body: "token issued at auth_date=1730000000",
        attributes: { "url.full": `${origin}/home` },
      });
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("logs.beforeSend > keeps the record's other attributes, and replaces any url.full they carry", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient({ posthogKey: "phc_web" }, { analyticsConsentGranted: true });
    const options = posthog.__getState().options as {
      logs?: {
        beforeSend?: (record: { body: string; attributes?: Record<string, unknown> }) => {
          body: string;
          attributes?: Record<string, unknown>;
        } | null;
      };
    };
    const beforeSend = options.logs?.beforeSend;
    expect(beforeSend).toBeTypeOf("function");
    const before = window.location.href;
    const origin = window.location.origin;
    try {
      window.history.replaceState(null, "", "/home?referral_id=1");
      expect(
        beforeSend?.({ body: "ok", attributes: { "http.method": "GET", n: 1 } }),
      ).toEqual({
        body: "ok",
        attributes: { "http.method": "GET", n: 1, "url.full": `${origin}/home` },
      });
      expect(
        beforeSend?.({
          body: "ok",
          attributes: { "url.full": "https://app.gogocash.co/home?referral_id=1" },
        }),
      ).toEqual({ body: "ok", attributes: { "url.full": `${origin}/home` } });
    } finally {
      window.history.replaceState(null, "", before);
    }
  });

  it("before_send > strips the referrer's user id and auth params from every URL property", async () => {
    // Invite links land as `/?referral_id=<userId>`. Autocapture, $pageleave
    // and heatmaps attach the full page URL, so the inviter's id reached
    // PostHog (and stuck in $initial_* person props) — the native Observe
    // filter (#2248) already drops it; the web client did not.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient(
      { posthogKey: "phc_web" },
      { analyticsConsentGranted: true },
    );
    const options = posthog.__getState().options as {
      before_send?: (event: Record<string, unknown>) => any;
    };

    const sent = options.before_send?.({
      event: "$pageview",
      properties: {
        $current_url:
          "https://app.gogocash.co/?referral_id=64f0c0ffee&utm_source=line",
        $referrer: "https://liff.line.me/x?code=abc&state=xyz",
        $set_once: {
          $initial_current_url:
            "https://app.gogocash.co/?referral_id=64f0c0ffee",
        },
      },
      $set_once: {
        $initial_current_url: "https://app.gogocash.co/?referral_id=64f0c0ffee",
      },
    });

    expect(sent.properties.$current_url).toBe(
      "https://app.gogocash.co/?utm_source=line",
    );
    expect(sent.properties.$referrer).toBe("https://liff.line.me/x");
    expect(sent.properties.$set_once.$initial_current_url).toBe(
      "https://app.gogocash.co/",
    );
    expect(sent.$set_once.$initial_current_url).toBe(
      "https://app.gogocash.co/",
    );
  });

  it("before_send > drops the URL fragment, where Telegram puts its signed sign-in data", async () => {
    // Telegram Mini Apps open `/#tgWebAppData=<signed user payload>`. The
    // fragment is not a query param, so the param list alone let it through
    // in $current_url, and the API accepts that payload as a sign-in for 24 h.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient(
      { posthogKey: "phc_web" },
      { analyticsConsentGranted: true },
    );
    const options = posthog.__getState().options as {
      before_send?: (event: Record<string, unknown>) => any;
    };

    const sent = options.before_send?.({
      event: "$pageview",
      properties: {
        $current_url:
          "https://app.gogocash.co/#tgWebAppData=query_id%3DAA%26user%3D%257B%2522id%2522%253A1%257D%26hash%3Dabc&tgWebAppVersion=8.0",
        $referrer: "https://app.gogocash.co/wallet?utm_source=tg#access_token=xyz",
        $set_once: {
          $initial_current_url: "https://app.gogocash.co/#tgWebAppData=x",
        },
      },
      $set_once: {
        $initial_current_url: "https://app.gogocash.co/#tgWebAppData=x",
      },
    });

    expect(sent.properties.$current_url).toBe("https://app.gogocash.co/");
    expect(sent.properties.$referrer).toBe(
      "https://app.gogocash.co/wallet?utm_source=tg",
    );
    expect(sent.properties.$set_once.$initial_current_url).toBe(
      "https://app.gogocash.co/",
    );
    expect(sent.$set_once.$initial_current_url).toBe(
      "https://app.gogocash.co/",
    );
  });

  it("before_send > strips the Firebase password-reset code from $current_url", async () => {
    // Firebase sends the reset link as /auth/action?mode=resetPassword&oobCode=<code>.
    // The code grants the reset, so it must not reach $current_url.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient(
      { posthogKey: "phc_web" },
      { analyticsConsentGranted: true },
    );
    const options = posthog.__getState().options as {
      before_send?: (event: Record<string, unknown>) => any;
    };

    const sent = options.before_send?.({
      event: "$pageview",
      properties: {
        $current_url:
          "https://app.gogocash.co/auth/action?mode=resetPassword&oobCode=CODE-1&lang=en",
      },
    });

    expect(sent.properties.$current_url).toBe(
      "https://app.gogocash.co/auth/action?mode=resetPassword&lang=en",
    );
  });

  it("before_send > keys heatmap buffers by a fragment-free URL, so Telegram's sign-in data never reaches $heatmap_data", async () => {
    // capture_heatmaps keys $heatmap_data by the raw href, fragment included.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient(
      { posthogKey: "phc_web" },
      { analyticsConsentGranted: true },
    );
    const options = posthog.__getState().options as {
      before_send?: (event: Record<string, unknown>) => any;
    };

    const sent = options.before_send?.({
      event: "$$heatmap",
      properties: {
        $heatmap_data: {
          "https://app.gogocash.co/home#tgWebAppData=abc": [{ x: 1 }],
          "https://app.gogocash.co/home": [{ x: 2 }],
        },
      },
    });

    expect(Object.keys(sent.properties.$heatmap_data)).toEqual([
      "https://app.gogocash.co/home",
    ]);
    expect(
      sent.properties.$heatmap_data["https://app.gogocash.co/home"],
    ).toEqual([{ x: 1 }, { x: 2 }]);
  });

  it("before_send > scrubs the top-level $set and $set_once, where posthog-js keeps person properties", async () => {
    // posthog-js puts $set and $set_once at the top level of the event, beside
    // properties, so a URL copied into a person property skipped the scrub.
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient(
      { posthogKey: "phc_web" },
      { analyticsConsentGranted: true },
    );
    const options = posthog.__getState().options as {
      before_send?: (event: Record<string, unknown>) => any;
    };

    const sent = options.before_send?.({
      event: "$pageview",
      $set_once: {
        $initial_current_url:
          "https://app.gogocash.co/home?referral_id=abc#tgWebAppData=x",
      },
      $set: {
        $current_url: "https://app.gogocash.co/p?token=t#tgWebAppData=x",
      },
    });

    expect(sent.$set_once.$initial_current_url).toBe(
      "https://app.gogocash.co/home",
    );
    expect(sent.$set.$current_url).toBe("https://app.gogocash.co/p");
  });

  it("before_send > strips the session entry URL and referrer, which posthog-js adds to every event", async () => {
    const { createPostHogClient, posthog } = await loadWebFactory();
    createPostHogClient(
      { posthogKey: "phc_web" },
      { analyticsConsentGranted: true },
    );
    const options = posthog.__getState().options as {
      before_send?: (event: Record<string, unknown>) => any;
    };

    const sent = options.before_send?.({
      event: "page_view",
      properties: {
        $session_entry_url:
          "https://app.gogocash.co/?referral_id=64f0c0ffee#tgWebAppData=x",
        $session_entry_referrer:
          "https://liff.line.me/x?code=abc#access_token=xyz",
      },
    });

    expect(sent.properties.$session_entry_url).toBe("https://app.gogocash.co/");
    expect(sent.properties.$session_entry_referrer).toBe(
      "https://liff.line.me/x",
    );
  });

  describe("#4941 > URLs posthog-js builds and stores itself", () => {
    it("init > masks the sign-in, reset and invite parameters wherever posthog-js builds a URL itself", async () => {
      const { createPostHogClient, posthog } = await loadWebFactory();
      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );

      // posthog-js 1.438 applies custom_personal_data_properties only while
      // mask_personal_data_properties is on: $current_url, the stored first
      // landing page sent with every /flags request, $session_entry_url,
      // heatmap keys, web vitals and replay meta.
      expect(posthog.__getState().options).toEqual(
        expect.objectContaining({
          mask_personal_data_properties: true,
          custom_personal_data_properties: [
            "access_token",
            "callbackUrl",
            "code",
            "email",
            "id_token",
            "liff.state",
            "oobCode",
            "phone",
            "referral_id",
            "refresh_token",
            "state",
            "tgWebAppData",
            "token",
          ],
        }),
      );
    });

    it("session_recording.maskCapturedNetworkRequestFn > strips the codes and the fragment from replay request URLs, the first navigation included", async () => {
      const { createPostHogClient, posthog } = await loadWebFactory();
      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );
      const options = posthog.__getState().options as {
        session_recording?: {
          maskCapturedNetworkRequestFn?: (
            request: Record<string, unknown>,
          ) => Record<string, unknown> | null | undefined;
        };
      };
      const mask = options.session_recording?.maskCapturedNetworkRequestFn;
      expect(mask).toEqual(expect.any(Function));

      // Replay records the page URL of the first navigation as an initial entry.
      const navigation = {
        name: "https://app.gogocash.co/auth/line-callback?code=abc&state=xyz&liff.state=%2Fwallet&keep=1#tgWebAppData=x",
        entryType: "navigation",
        initiatorType: "navigation",
        isInitial: true,
        startTime: 0,
        duration: 12,
      };
      expect(mask?.(navigation)).toEqual({
        ...navigation,
        name: "https://app.gogocash.co/auth/line-callback?keep=1",
      });
      // posthog-js passes replay meta and $url_changed hrefs as { name }.
      expect(
        mask?.({
          name: "https://app.gogocash.co/?referral_id=64f0c0ffee#tgWebAppData=x",
        }),
      ).toEqual({ name: "https://app.gogocash.co/" });
      const plain = {
        name: "https://api.gogocash.co/offers?page=2",
        entryType: "resource",
        initiatorType: "fetch",
      };
      expect(mask?.(plain)).toEqual(plain);
    });

    it("session_recording.maskCapturedNetworkRequestFn > drops payloads, headers and notRestoredReasons, and scrubs the name", async () => {
      const { createPostHogClient, posthog } = await loadWebFactory();
      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );
      const options = posthog.__getState().options as {
        session_recording?: {
          maskCapturedNetworkRequestFn?: (
            request: Record<string, unknown>,
          ) => Record<string, unknown> | null | undefined;
        };
      };
      const mask = options.session_recording?.maskCapturedNetworkRequestFn;

      const kept = mask?.({
        name: "https://api.gogocash.co/offers?code=abc&page=2",
        entryType: "resource",
        initiatorType: "fetch",
        requestBody: '{"code":"abc"}',
        responseBody: '{"token":"abc"}',
        requestHeaders: { authorization: "Bearer abc" },
        responseHeaders: { "set-cookie": "sid=abc" },
        notRestoredReasons: { url: "https://app.gogocash.co/?referral_id=abc" },
      });
      expect(kept?.name).toBe("https://api.gogocash.co/offers?page=2");
      expect(kept).toMatchObject({
        entryType: "resource",
        initiatorType: "fetch",
      });
      for (const field of [
        "requestBody",
        "responseBody",
        "requestHeaders",
        "responseHeaders",
        "notRestoredReasons",
      ]) {
        expect(kept?.[field], field).toBeUndefined();
      }
    });

    it("after opt-in > rewrites a first-landing pair an earlier build stored, so /flags sends none of its codes", async () => {
      const { createPostHogClient, posthog } = await loadWebFactory();
      posthog.__setProperty("$initial_person_info", {
        r: "https://app.gogocash.co/auth/line-callback?code=abc&state=xyz",
        u: "https://app.gogocash.co/?referral_id=64f0c0ffee&utm_source=line#tgWebAppData=x",
      });

      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );

      expect(posthog.get_property("$initial_person_info")).toEqual({
        r: "https://app.gogocash.co/auth/line-callback",
        u: "https://app.gogocash.co/?utm_source=line",
      });
      const methods = posthog.__getState().calls.map((c) => c.method);
      expect(methods.filter((method) => method === "register")).toHaveLength(1);
      expect(methods.indexOf("register")).toBeGreaterThan(
        methods.indexOf("opt_in_capturing"),
      );
    });

    it("PIN: after opt-in > leaves a clean stored pair alone", async () => {
      const { createPostHogClient, posthog } = await loadWebFactory();
      const clean = {
        r: "$direct",
        u: "https://app.gogocash.co/shops?utm_source=line",
      };
      posthog.__setProperty("$initial_person_info", clean);

      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );

      expect(posthog.get_property("$initial_person_info")).toEqual(clean);
      expect(posthog.__getState().calls.map((c) => c.method)).not.toContain(
        "register",
      );
    });

    it("after re-grant > rewrites the pair stored while consent was withdrawn, so /flags sends none of its codes", async () => {
      const { createPostHogClient, posthog } = await loadWebFactory();
      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );
      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: false },
      );
      // Withdrawal clears posthog-js's stored pair. The re-grant's $opt_in stores
      // a fresh raw pair, and init is skipped because the key is unchanged.
      posthog.__setProperty("$initial_person_info", {
        r: "https://app.gogocash.co/auth/line-callback?code=abc&state=xyz",
        u: "https://app.gogocash.co/?referral_id=64f0c0ffee&utm_source=line#tgWebAppData=x",
      });
      const registerCount = () =>
        posthog
          .__getState()
          .calls.filter((c) => c.method === "register").length;
      const before = registerCount();

      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );

      expect(registerCount()).toBe(before + 1);
      expect(posthog.get_property("$initial_person_info")).toEqual({
        r: "https://app.gogocash.co/auth/line-callback",
        u: "https://app.gogocash.co/?utm_source=line",
      });
    });

    it("after opt-in > keeps the other keys of a stored pair when it rewrites the landing URLs", async () => {
      const { createPostHogClient, posthog } = await loadWebFactory();
      posthog.__setProperty("$initial_person_info", {
        r: "https://app.gogocash.co/auth/line-callback?code=abc",
        u: "https://app.gogocash.co/?code=abc",
        extra: "kept",
      });

      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );

      expect(posthog.get_property("$initial_person_info")).toEqual({
        r: "https://app.gogocash.co/auth/line-callback",
        u: "https://app.gogocash.co/",
        extra: "kept",
      });
    });
  });

  describe("Core Web Vitals (the $web_vitals event)", () => {
    const SURVIVOR = /QX[a-z]+QX/;

    async function loadBeforeSend() {
      const { createPostHogClient, posthog } = await loadWebFactory();
      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );
      const options = posthog.__getState().options as {
        before_send?: (event: Record<string, unknown>) => any;
      };
      expect(options.before_send).toBeTypeOf("function");
      return { posthog, beforeSend: options.before_send! };
    }

    it("init > turns Core Web Vitals on, and leaves network timing to the PostHog project", async () => {
      const { createPostHogClient, posthog } = await loadWebFactory();
      createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: true },
      );

      const options = posthog.__getState().options as {
        capture_performance?: unknown;
        disable_session_recording?: boolean;
      };
      // posthog-js starts web vitals only when the client says so or the
      // PostHog project does; the project's switch was off, so no $web_vitals
      // ever arrived. Exactly { web_vitals: true }, with no network_timing key:
      // posthog-js resolves network_timing per key (a client boolean wins,
      // otherwise the project's setting applies), and only session replay reads
      // it. Not naming it keeps whatever the project says, and replay stays off
      // until SessionReplayGate starts it.
      expect(options.capture_performance).toEqual({ web_vitals: true });
      expect(options.disable_session_recording).toBe(true);
    });

    it("PIN: init > passes no vitals option to posthog-js before product_analytics consent", async () => {
      const { createPostHogClient, noOpPostHogClient, posthog } =
        await loadWebFactory();

      const client = createPostHogClient(
        { posthogKey: "phc_web" },
        { analyticsConsentGranted: false },
      );

      expect(client).toBe(noOpPostHogClient);
      const state = posthog.__getState();
      expect(state.initialized).toBe(false);
      expect(state.calls.map((call) => call.method)).not.toContain("init");
    });

    it("before_send > strips the sign-in codes and the fragment from every URL a $web_vitals event carries", async () => {
      // posthog-js builds a $web_vitals event from nested metric objects
      // ($web_vitals_<NAME>_event), each with its own $current_url, an optional
      // navigationURL, and (LCP) the resource URL in attribution.url. posthog-js
      // masks them itself; this is the second layer, so a URL that slips past
      // posthog-js still loses its codes. Only the top-level URL was scrubbed.
      const { beforeSend } = await loadBeforeSend();

      const sent = beforeSend({
        event: "$web_vitals",
        properties: {
          $current_url:
            "https://app.gogocash.co/auth/callback?code=QXtopcodeQX&state=QXtopstateQX&keep=1#access_token=QXtophashQX",
          $web_vitals_LCP_event: {
            name: "LCP",
            value: 1850,
            rating: "good",
            delta: 1850,
            id: "v5-1700000000000-1",
            navigationType: "navigate",
            navigationURL:
              "https://app.gogocash.co/auth/callback?code=QXlcpnavQX&keep=1#tgWebAppData=QXlcphashQX",
            $current_url:
              "https://app.gogocash.co/auth/callback?code=QXlcpcodeQX&token=QXlcptokenQX&keep=1#x",
            attribution: {
              url: "https://cdn.gogocash.co/brand.png?token=QXlcpattrQX&w=64#frag",
              target: "div#hero > img.logo",
              timeToFirstByte: 120,
              elementRenderDelay: 40,
            },
            timestamp: 1_700_000_000_000,
            $session_id: "session-1",
          },
          $web_vitals_LCP_value: 1850,
          $web_vitals_INP_event: {
            name: "INP",
            value: 96,
            rating: "good",
            $current_url:
              "https://app.gogocash.co/?referral_id=QXinpreferralQX&utm_source=line",
            attribution: {
              interactionTarget: "button#cta",
              interactionType: "pointer",
            },
          },
          $web_vitals_INP_value: 96,
          $web_vitals_CLS_event: {
            name: "CLS",
            value: 0.02,
            rating: "good",
            navigationURL:
              "https://app.gogocash.co/auth/action?mode=resetPassword&oobCode=QXclsoobQX&lang=en",
            $current_url:
              "https://app.gogocash.co/auth/action?mode=resetPassword&oobCode=QXclscodeQX&lang=en",
          },
          $web_vitals_CLS_value: 0.02,
          $web_vitals_FCP_event: {
            name: "FCP",
            value: 900,
            rating: "good",
            $current_url: "https://app.gogocash.co/home",
          },
          $web_vitals_FCP_value: 900,
        },
      });

      const properties = sent.properties;
      expect(properties.$current_url).toBe(
        "https://app.gogocash.co/auth/callback?keep=1",
      );
      expect(properties.$web_vitals_LCP_event.$current_url).toBe(
        "https://app.gogocash.co/auth/callback?keep=1",
      );
      expect(properties.$web_vitals_LCP_event.navigationURL).toBe(
        "https://app.gogocash.co/auth/callback?keep=1",
      );
      expect(properties.$web_vitals_LCP_event.attribution.url).toBe(
        "https://cdn.gogocash.co/brand.png?w=64",
      );
      expect(properties.$web_vitals_INP_event.$current_url).toBe(
        "https://app.gogocash.co/?utm_source=line",
      );
      expect(properties.$web_vitals_CLS_event.navigationURL).toBe(
        "https://app.gogocash.co/auth/action?mode=resetPassword&lang=en",
      );
      expect(properties.$web_vitals_CLS_event.$current_url).toBe(
        "https://app.gogocash.co/auth/action?mode=resetPassword&lang=en",
      );
      expect(properties.$web_vitals_FCP_event.$current_url).toBe(
        "https://app.gogocash.co/home",
      );
      expect(JSON.stringify(sent)).not.toMatch(SURVIVOR);
    });

    it("before_send > keeps the metrics themselves, and element selectors that contain a # or a ?", async () => {
      // The scrub is URL-shaped on purpose: it must not mangle a CSS selector
      // such as `div#hero > img`, or any number, rating or id.
      const { beforeSend } = await loadBeforeSend();
      const metric = {
        name: "LCP",
        value: 1850,
        rating: "needs-improvement",
        delta: 12,
        id: "v5-1700000000000-1",
        navigationType: "reload",
        navigationId: 3,
        $current_url: "https://app.gogocash.co/home",
        attribution: {
          target: "div#hero > img.logo[src*='?']",
          interactionTarget: "button#cta",
          timeToFirstByte: 120,
          resourceLoadDelay: 8,
          resourceLoadDuration: 31,
          elementRenderDelay: 40,
          loadState: "complete",
        },
        timestamp: 1_700_000_000_000,
        $session_id: "session-1",
        $window_id: "window-1",
      };

      const sent = beforeSend({
        event: "$web_vitals",
        properties: {
          $current_url: "https://app.gogocash.co/home",
          // A deep copy: before_send may mutate its input, and the expectation
          // below must compare against an untouched original.
          $web_vitals_LCP_event: JSON.parse(JSON.stringify(metric)),
          $web_vitals_LCP_value: 1850,
        },
      });

      expect(sent.properties.$web_vitals_LCP_event).toEqual(metric);
      expect(sent.properties.$web_vitals_LCP_value).toBe(1850);
    });

    it("before_send > drops a chat link's context and raw src from the URLs in a $web_vitals event", async () => {
      // /wallet/support?context=missing_order:<claim id> puts a record id in the
      // page URL, and posthog-js copies that URL into every metric.
      const { beforeSend } = await loadBeforeSend();

      const sent = beforeSend({
        event: "$web_vitals",
        properties: {
          $current_url:
            "https://app.gogocash.co/wallet/support?src=QXrawsrcQX&context=missing_order:QXclaimQX&lang=en",
          $web_vitals_INP_event: {
            name: "INP",
            value: 120,
            navigationURL:
              "https://app.gogocash.co/wallet/support?context=missing_order:QXnavclaimQX&src=QXnavsrcQX",
            $current_url:
              "https://app.gogocash.co/wallet/support?src=QXinpsrcQX&context=missing_order:QXinpclaimQX&lang=en",
          },
          $web_vitals_INP_value: 120,
        },
      });

      expect(sent.properties.$current_url).toBe(
        "https://app.gogocash.co/wallet/support?lang=en",
      );
      expect(sent.properties.$web_vitals_INP_event.navigationURL).toBe(
        "https://app.gogocash.co/wallet/support",
      );
      expect(sent.properties.$web_vitals_INP_event.$current_url).toBe(
        "https://app.gogocash.co/wallet/support?lang=en",
      );
      expect(JSON.stringify(sent)).not.toMatch(SURVIVOR);
    });
  });

  it("given consent withdrawn > then opts out without flush", async () => {
    const { createPostHogClient, noOpPostHogClient, posthog } =
      await loadWebFactory();
    const { getRegisteredAnalyticsAdapter } =
      await import("@mobile/analytics/adapters");

    createPostHogClient(
      { posthogKey: "phc_web" },
      { analyticsConsentGranted: true },
    );
    expect(getRegisteredAnalyticsAdapter("PH")).toBeDefined();

    const withdrawn = createPostHogClient(
      { posthogKey: "phc_web" },
      { analyticsConsentGranted: false },
    );

    expect(withdrawn).toBe(noOpPostHogClient);
    expect(getRegisteredAnalyticsAdapter("PH")).toBeUndefined();
    const methods = posthog.__getState().calls.map((c) => c.method);
    expect(methods).not.toContain("flush");
    expect(methods).toContain("reset");
    expect(methods).toContain("opt_out_capturing");
    expect(methods.indexOf("reset")).toBeLessThan(
      methods.indexOf("opt_out_capturing"),
    );
  });

  it("binds a pre-consent flag subscription after web consent is granted", async () => {
    const { createPostHogClient, posthogAnalytics, posthog } =
      await loadWebFactory();
    const callback = vi.fn();
    const unsubscribe = posthogAnalytics.onFeatureFlags(callback);

    createPostHogClient(
      { posthogKey: "phc_deferred_web" },
      { analyticsConsentGranted: false },
    );
    expect(
      posthog
        .__getState()
        .calls.some((call) => call.method === "onFeatureFlags"),
    ).toBe(false);

    posthogAnalytics.setConsent(true);
    posthog.__notifyFeatureFlags();
    expect(callback).toHaveBeenCalledTimes(1);

    unsubscribe();
    posthog.__notifyFeatureFlags();
    expect(callback).toHaveBeenCalledTimes(1);
  });
});
