import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The record-then-save half of a first-run consent decision, shared by the web
 * banner and the native OS alert. The rule it exists to keep (prod-readiness
 * F13): the server audit row is written FIRST, and only a confirmed write is
 * persisted locally — a failed POST must never read as a decision.
 */

const DISMISSED_KEY = "pdpa_consent_banner_dismissed_v1";
const GRANULAR_KEY = "pdpa_granular_consent_v1";

type Harness = {
  store: Map<string, string>;
  fetchMock: ReturnType<typeof vi.fn>;
  steps: string[];
};

function mockPlatform(os: "ios" | "android" | "web"): Harness {
  const store = new Map<string, string>();
  const steps: string[] = [];
  vi.doMock("react-native", () => ({ Platform: { OS: os } }));
  vi.doMock("expo-secure-store", () => ({
    getItemAsync: vi.fn(async (key: string) => store.get(key) ?? null),
    setItemAsync: vi.fn(async (key: string, value: string) => {
      store.set(key, value);
    }),
    deleteItemAsync: vi.fn(async (key: string) => {
      store.delete(key);
    }),
  }));
  vi.doMock("@mobile/config/env", () => ({
    getMobileEnv: () => ({ apiUrl: "https://api.test" }),
  }));
  vi.doMock("@mobile/auth/referralStep", () => ({
    reportReferralStep: ({ step }: { step: string }) => {
      steps.push(step);
    },
  }));
  const fetchMock = vi.fn(
    async () => new Response(JSON.stringify({ recorded: true }), { status: 200 }),
  );
  vi.stubGlobal("fetch", fetchMock);
  if (os === "web") {
    const local = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => local.get(key) ?? null,
      setItem: (key: string, value: string) => {
        local.set(key, value);
      },
      removeItem: (key: string) => {
        local.delete(key);
      },
    });
    return { store: local, fetchMock, steps };
  }
  return { store, fetchMock, steps };
}

function consentBodies(fetchMock: ReturnType<typeof vi.fn>) {
  return fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith("/pdpa/consent"))
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

describe("native alert consent decisions", () => {
  let harness: Harness;

  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  for (const os of ["ios", "android"] as const) {
    it(`${os} allow > posts IN_APP_ONBOARDING naming the alert, grants product analytics only, then saves`, async () => {
      harness = mockPlatform(os);
      const { acceptAnalyticsConsent } = await import("@mobile/pdpa/consentDecision");

      await expect(acceptAnalyticsConsent(os)).resolves.toBe(true);

      const bodies = consentBodies(harness.fetchMock);
      expect(bodies).toHaveLength(1);
      expect(bodies[0].method).toBe("IN_APP_ONBOARDING");
      expect(bodies[0].purposes).toEqual([
        {
          consentText: `Essential cashback & contract — banner accept (native-alert-${os})`,
          granted: true,
          purposeCode: "CASHBACK_TRACKING",
        },
        {
          consentText: `Product analytics — banner accept (native-alert-${os})`,
          granted: true,
          purposeCode: "ANALYTICS_TRACKING",
        },
      ]);
      const saved = JSON.parse(harness.store.get(GRANULAR_KEY) ?? "{}");
      expect(saved.product_analytics).toBe(true);
      expect(saved.marketing_analytics).toBe(false);
      expect(harness.steps).toEqual(["consent_accepted"]);
    });

    it(`${os} essential only > posts the refusal rows, then saves every optional purpose off`, async () => {
      harness = mockPlatform(os);
      const { rejectNonEssentialConsent } = await import(
        "@mobile/pdpa/consentDecision"
      );

      await expect(rejectNonEssentialConsent(os)).resolves.toBe(true);

      const bodies = consentBodies(harness.fetchMock);
      expect(bodies).toHaveLength(1);
      expect(bodies[0].method).toBe("IN_APP_ONBOARDING");
      expect(bodies[0].purposes).toEqual([
        {
          consentText: `Essential cashback & contract — reject non-essential (native-alert-${os})`,
          granted: true,
          purposeCode: "CASHBACK_TRACKING",
        },
        {
          consentText: `Product analytics — reject non-essential (native-alert-${os})`,
          granted: false,
          purposeCode: "ANALYTICS_TRACKING",
        },
        {
          consentText: `Marketing analytics — banner decline (native-alert-${os})`,
          granted: false,
          purposeCode: "marketing_analytics",
        },
      ]);
      const saved = JSON.parse(harness.store.get(GRANULAR_KEY) ?? "{}");
      expect(saved.product_analytics).toBe(false);
      expect(saved.session_replay).toBe(false);
      expect(saved.marketing_analytics).toBe(false);
      expect(harness.steps).toEqual(["consent_declined"]);
    });
  }

  it("a failed audit write saves nothing locally and reports false", async () => {
    harness = mockPlatform("ios");
    harness.fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    const { acceptAnalyticsConsent, rejectNonEssentialConsent } = await import(
      "@mobile/pdpa/consentDecision"
    );

    await expect(acceptAnalyticsConsent("ios")).resolves.toBe(false);
    await expect(rejectNonEssentialConsent("ios")).resolves.toBe(false);

    expect(harness.store.has(GRANULAR_KEY)).toBe(false);
    expect(harness.store.has(DISMISSED_KEY)).toBe(false);
  });

  it("a network error is a failed write too, never a thrown decision", async () => {
    harness = mockPlatform("android");
    harness.fetchMock.mockRejectedValue(new TypeError("Network request failed"));
    const { acceptAnalyticsConsent } = await import("@mobile/pdpa/consentDecision");

    await expect(acceptAnalyticsConsent("android")).resolves.toBe(false);
    expect(harness.store.has(GRANULAR_KEY)).toBe(false);
  });

  it("the decision module itself never marks the prompt dismissed — the caller does, after it closes", async () => {
    harness = mockPlatform("ios");
    const { acceptAnalyticsConsent } = await import("@mobile/pdpa/consentDecision");

    await acceptAnalyticsConsent("ios");

    expect(harness.store.has(DISMISSED_KEY)).toBe(false);
  });
});

describe("recordThenSaveOnboardingConsent", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("runs save only after the server confirms, and never when it refuses", async () => {
    const harness = mockPlatform("web");
    const { recordThenSaveOnboardingConsent } = await import(
      "@mobile/pdpa/consentDecision"
    );
    const order: string[] = [];
    harness.fetchMock.mockImplementation(async () => {
      order.push("record");
      return new Response(JSON.stringify({ recorded: true }), { status: 200 });
    });
    const save = vi.fn(async () => {
      order.push("save");
    });

    await expect(
      recordThenSaveOnboardingConsent({
        purposes: [{ purposeCode: "CASHBACK_TRACKING", granted: true }],
        save,
      }),
    ).resolves.toBe(true);
    expect(order).toEqual(["record", "save"]);
    expect(consentBodies(harness.fetchMock)[0].method).toBe("IN_APP_ONBOARDING");

    harness.fetchMock.mockResolvedValue(new Response(null, { status: 503 }));
    save.mockClear();
    await expect(
      recordThenSaveOnboardingConsent({
        purposes: [{ purposeCode: "CASHBACK_TRACKING", granted: true }],
        save,
      }),
    ).resolves.toBe(false);
    expect(save).not.toHaveBeenCalled();
  });
});

describe("savePrivacyCenterConsent", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  for (const os of ["ios", "android"] as const) {
    it(`${os} > a Privacy Center save is a decision, so the first-run alert is retired`, async () => {
      const harness = mockPlatform(os);
      const { savePrivacyCenterConsent } = await import(
        "@mobile/pdpa/consentDecision"
      );

      const next = await savePrivacyCenterConsent(
        { product_analytics: true },
        { platformOS: os },
      );

      expect(next.product_analytics).toBe(true);
      expect(harness.store.get(DISMISSED_KEY)).toBe("1");
      expect(consentBodies(harness.fetchMock)[0].method).toBe("PRIVACY_CENTER");
    });
  }

  it("web > keeps today's behaviour: the save does not touch the banner's dismissed flag", async () => {
    const harness = mockPlatform("web");
    const { savePrivacyCenterConsent } = await import(
      "@mobile/pdpa/consentDecision"
    );

    await savePrivacyCenterConsent({ product_analytics: true }, { platformOS: "web" });

    expect(harness.store.has(DISMISSED_KEY)).toBe(false);
  });

  /*
   * prod-readiness F13: the prompt is retired only by a decision the server has
   * persisted. The local save still applies at once (a withdrawal must never
   * wait on the network), but a failed audit write leaves the first-run prompt
   * pending, so the next Home visit collects a server-confirmed row.
   */
  for (const os of ["ios", "android"] as const) {
    it(`${os} > a failed audit write keeps the first-run prompt pending, while the choice still applies locally`, async () => {
      const harness = mockPlatform(os);
      harness.fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
      const { savePrivacyCenterConsent } = await import(
        "@mobile/pdpa/consentDecision"
      );

      const next = await savePrivacyCenterConsent(
        { product_analytics: false },
        { platformOS: os },
      );

      expect(next.product_analytics).toBe(false);
      expect(JSON.parse(harness.store.get(GRANULAR_KEY) ?? "{}").product_analytics).toBe(
        false,
      );
      expect(harness.store.has(DISMISSED_KEY)).toBe(false);
    });
  }

  it("a network error on the audit write also keeps the prompt pending", async () => {
    const harness = mockPlatform("android");
    harness.fetchMock.mockRejectedValue(new TypeError("Network request failed"));
    const { savePrivacyCenterConsent } = await import(
      "@mobile/pdpa/consentDecision"
    );

    await savePrivacyCenterConsent({ product_analytics: true }, { platformOS: "android" });

    expect(harness.store.has(DISMISSED_KEY)).toBe(false);
  });
});
