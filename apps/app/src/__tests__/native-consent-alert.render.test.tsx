import fs from "node:fs";
import path from "node:path";

import { createElement } from "react";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Owner decision 2026-09-27: on iOS and Android the PDPA analytics consent is
 * the OS-native alert, shown after the first Home load; web keeps its banner
 * byte-identical (customer-cookie-consent.render.test.tsx is unchanged).
 *
 * The harness renders against react-native-web, where Alert.alert is a no-op,
 * so `react-native` is re-exported here with a switchable Platform.OS and a spy
 * for Alert.alert. expo-router's useFocusEffect is driven by a tiny focus bus so
 * a test can blur and re-focus Home.
 */
const h = vi.hoisted(() => ({
  os: "ios" as string,
  alert: vi.fn(),
  push: vi.fn(),
  focused: true,
  focusListeners: new Set<(focused: boolean) => void>(),
  secure: new Map<string, string>(),
  steps: [] as string[],
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Alert: { alert: h.alert },
    Platform: {
      ...actual.Platform,
      get OS() {
        return h.os;
      },
    },
  };
});

vi.mock("expo-secure-store", () => ({
  getItemAsync: async (key: string) => h.secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => {
    h.secure.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    h.secure.delete(key);
  },
}));

vi.mock("expo-router", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    Link: ({ children }: { children: unknown }) => children,
    usePathname: () => "/",
    useLocalSearchParams: () => ({}),
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => false,
      navigate: vi.fn(),
      push: h.push,
      replace: vi.fn(),
    }),
    useFocusEffect: (effect: () => void | (() => void)) => {
      const [focused, setFocused] = React.useState(h.focused);
      React.useEffect(() => {
        const listener = (next: boolean) => setFocused(next);
        h.focusListeners.add(listener);
        return () => {
          h.focusListeners.delete(listener);
        };
      }, []);
      React.useEffect(
        () => (focused ? effect() : undefined),
        [focused, effect],
      );
    },
  };
});

vi.mock("@mobile/auth/referralStep", () => ({
  reportReferralStep: ({ step }: { step: string }) => {
    h.steps.push(step);
  },
}));

import { CustomerCookieConsentBanner } from "@mobile/components/CustomerCookieConsentBanner";
import {
  CONSENT_POLICY_VERSION,
  _resetConsentCacheForTesting,
} from "@mobile/pdpa/cookieConsentStorage";
import {
  resetConsentPromptBlockersForTests,
  setConsentPromptBlocker,
} from "@mobile/pdpa/consentPromptBlockers";
import {
  NATIVE_CONSENT_ALERT_MESSAGE,
  resetNativeConsentAlertForTests,
} from "@mobile/pdpa/nativeConsentAlert";
import { useNativeConsentAlert } from "@mobile/pdpa/useNativeConsentAlert";

const DISMISSED_KEY = "pdpa_consent_banner_dismissed_v1";
const GRANULAR_KEY = "pdpa_granular_consent_v1";
const TITLE = "We use in-app analytics to improve GoGoCash.";
const SAVE_FAILED =
  "We could not save your choice. Check your connection and try again.";

type AlertButton = { text: string; style?: string; onPress?: () => void };
type AlertOptions = {
  cancelable?: boolean;
  userInterfaceStyle?: string;
  onDismiss?: () => void;
};

function HomeProbe({ homeSettled }: { homeSettled: boolean }) {
  useNativeConsentAlert({ homeSettled });
  return null;
}

function mountHome(homeSettled = true) {
  return render(createElement(HomeProbe, { homeSettled }));
}

async function flush() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

function alertCall(index: number) {
  const call = h.alert.mock.calls[index];
  if (!call) throw new Error(`Alert.alert call #${index} did not happen`);
  const [title, message, buttons, options] = call as [
    string,
    string | undefined,
    AlertButton[],
    AlertOptions,
  ];
  return { title, message, buttons, options };
}

function press(index: number, label: string) {
  const button = alertCall(index).buttons.find((b) => b.text === label);
  if (!button?.onPress) throw new Error(`No "${label}" button on alert #${index}`);
  act(() => {
    button.onPress?.();
  });
}

function setFocus(focused: boolean) {
  h.focused = focused;
  act(() => {
    for (const listener of h.focusListeners) listener(focused);
  });
}

function consentBodies() {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([url]) => String(url).includes("/pdpa/consent"))
    .map(([, init]) => JSON.parse(String((init as RequestInit).body)));
}

/*
 * The render setup imports cookieConsentStorage before this file's
 * `react-native` mock applies, so in this harness the storage module persists
 * through its web branch (localStorage) even while the hook sees iOS/Android.
 * The SecureStore branch is pinned in src/pdpa/consentDecision.test.ts. Seed
 * and read through `stored` so the assertions hold whichever branch persisted.
 */
const stored = {
  get(key: string): string | undefined {
    return window.localStorage.getItem(key) ?? h.secure.get(key);
  },
  has(key: string): boolean {
    return stored.get(key) !== undefined;
  },
  set(key: string, value: string) {
    window.localStorage.setItem(key, value);
    h.secure.set(key, value);
  },
  clear() {
    window.localStorage.clear();
    h.secure.clear();
  },
};

function storeDecidedRecord(policyVersion = CONSENT_POLICY_VERSION) {
  stored.set(DISMISSED_KEY, "1");
  stored.set(
    GRANULAR_KEY,
    JSON.stringify({
      essential: true,
      product_analytics: false,
      session_replay: false,
      marketing_analytics: false,
      storage_version: 2,
      policy_version: policyVersion,
    }),
  );
}

describe("native consent alert (useNativeConsentAlert)", () => {
  beforeEach(() => {
    h.os = "ios";
    h.alert.mockReset();
    h.push.mockReset();
    h.focused = true;
    h.focusListeners.clear();
    stored.clear();
    h.steps.length = 0;
    _resetConsentCacheForTesting();
    resetNativeConsentAlertForTests();
    resetConsentPromptBlockersForTests();
    vi.mocked(globalThis.fetch).mockReset();
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ recorded: true }), { status: 200 }),
    );
  });

  afterEach(() => {
    resetNativeConsentAlertForTests();
    resetConsentPromptBlockersForTests();
  });

  it("ios > waits for the first Home load, then shows the OS alert exactly once", async () => {
    const view = mountHome(false);
    await flush();
    expect(h.alert).not.toHaveBeenCalled();

    view.rerender(createElement(HomeProbe, { homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    const { title, message, buttons, options } = alertCall(0);
    expect(title).toBe(TITLE);
    expect(message).toBe(NATIVE_CONSENT_ALERT_MESSAGE);
    expect(buttons.map((b) => b.text)).toEqual([
      "Allow analytics",
      "Essential only",
      "Privacy Notice",
    ]);
    expect(buttons.every((b) => b.style === "default")).toBe(true);
    expect(options.cancelable).toBe(false);
    expect(options.userInterfaceStyle).toMatch(/^(light|dark)$/);
    expect(typeof options.onDismiss).toBe("function");
    expect(h.steps).toEqual(["consent_shown"]);

    view.rerender(createElement(HomeProbe, { homeSettled: true }));
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("android > positive button last, Privacy Notice as the neutral one, the shared truthful wording", async () => {
    h.os = "android";
    mountHome();

    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    const { message, buttons, options } = alertCall(0);
    expect(message).toBe(NATIVE_CONSENT_ALERT_MESSAGE);
    expect(buttons.map((b) => b.text)).toEqual([
      "Privacy Notice",
      "Essential only",
      "Allow analytics",
    ]);
    expect(options.cancelable).toBe(false);
  });

  it("allow > posts IN_APP_ONBOARDING first, and only then marks the prompt dismissed", async () => {
    mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    press(0, "Allow analytics");

    await waitFor(() => expect(stored.get(DISMISSED_KEY)).toBe("1"));
    const bodies = consentBodies();
    expect(bodies).toHaveLength(1);
    expect(bodies[0].method).toBe("IN_APP_ONBOARDING");
    expect(bodies[0].purposes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          purposeCode: "ANALYTICS_TRACKING",
          granted: true,
          consentText: "Product analytics — banner accept (native-alert-ios)",
        }),
      ]),
    );
    expect(
      bodies[0].purposes.some(
        (p: { purposeCode: string }) => p.purposeCode === "marketing_analytics",
      ),
    ).toBe(false);
    expect(JSON.parse(stored.get(GRANULAR_KEY) ?? "{}").product_analytics).toBe(
      true,
    );
    expect(h.steps).toEqual(["consent_shown", "consent_accepted"]);
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("essential only > posts the refusal and dismisses with analytics off", async () => {
    h.os = "android";
    mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    press(0, "Essential only");

    await waitFor(() => expect(stored.get(DISMISSED_KEY)).toBe("1"));
    const [body] = consentBodies();
    expect(body.method).toBe("IN_APP_ONBOARDING");
    expect(body.purposes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ purposeCode: "ANALYTICS_TRACKING", granted: false }),
        expect.objectContaining({ purposeCode: "marketing_analytics", granted: false }),
      ]),
    );
    expect(JSON.parse(stored.get(GRANULAR_KEY) ?? "{}").product_analytics).toBe(
      false,
    );
    expect(h.steps).toEqual(["consent_shown", "consent_declined"]);
  });

  it("save failure > never dismisses; says so, and Try again asks again", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 500 }));
    mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    press(0, "Allow analytics");

    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
    const failure = alertCall(1);
    expect(failure.message).toBe(SAVE_FAILED);
    // Android maps the LAST button to positive, iOS draws the last one on the
    // right: Try again is the primary action, Not now the way out.
    expect(failure.buttons.map((b) => b.text)).toEqual(["Not now", "Try again"]);
    expect(failure.options.cancelable).toBe(false);
    expect(stored.has(DISMISSED_KEY)).toBe(false);
    expect(stored.has(GRANULAR_KEY)).toBe(false);

    press(1, "Try again");

    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(3));
    expect(alertCall(2).title).toBe(TITLE);
    expect(alertCall(2).buttons.map((b) => b.text)).toContain("Allow analytics");
    expect(stored.has(DISMISSED_KEY)).toBe(false);
  });

  /*
   * Both alerts are non-cancelable, so without a second button a member who is
   * offline — or whose /pdpa/consent is failing — could never get past the
   * prompt to a working Home. "Not now" decides nothing: analytics stays off,
   * and the prompt comes back next session.
   */
  it("save failure > Not now keeps the choice pending with analytics off, frees Home, and asks again next session", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 503 }));
    const view = mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    press(0, "Essential only");
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
    press(1, "Not now");

    await flush();
    expect(h.alert).toHaveBeenCalledTimes(2);
    expect(stored.has(DISMISSED_KEY)).toBe(false);
    expect(stored.has(GRANULAR_KEY)).toBe(false);

    // Leaving Home and coming back in the same session does not re-lock it.
    setFocus(false);
    setFocus(true);
    await flush();
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(2);

    // Next session (a new JS process): the choice is still pending, so ask.
    view.unmount();
    resetNativeConsentAlertForTests();
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ recorded: true }), { status: 200 }),
    );
    mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(3));
    expect(alertCall(2).title).toBe(TITLE);
  });

  it("save failure > a defensive dismiss of the failure alert frees Home like Not now", async () => {
    h.os = "android";
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 500 }));
    mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    press(0, "Allow analytics");
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
    act(() => {
      alertCall(1).options.onDismiss?.();
    });

    await flush();
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(2);
    expect(stored.has(DISMISSED_KEY)).toBe(false);
  });

  it("Privacy Notice > records nothing, opens /privacy-notice and asks again when Home is focused again", async () => {
    mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    press(0, "Privacy Notice");

    expect(h.push).toHaveBeenCalledWith("/privacy-notice");
    await flush();
    expect(consentBodies()).toHaveLength(0);
    expect(stored.has(DISMISSED_KEY)).toBe(false);
    // Still on Home (navigation not yet blurred it): no second alert.
    expect(h.alert).toHaveBeenCalledTimes(1);

    setFocus(false);
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);

    setFocus(true);
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
    expect(alertCall(1).title).toBe(TITLE);
    // consent_shown is the funnel's "reached the prompt" step — once per session.
    expect(h.steps).toEqual(["consent_shown"]);
  });

  it("a decision made on the Privacy Center while away retires the re-ask", async () => {
    mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    press(0, "Privacy Notice");
    setFocus(false);

    const { savePrivacyCenterConsent } = await import("@mobile/pdpa/consentDecision");
    await act(async () => {
      await savePrivacyCenterConsent({ product_analytics: false }, { platformOS: "ios" });
    });

    setFocus(true);
    await flush();
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("a Privacy Center decision made before the alert ever showed is honoured on return (the dismissed flag is re-read before presenting)", async () => {
    const view = mountHome(false);
    await flush();
    expect(h.alert).not.toHaveBeenCalled();
    // The member leaves Home before its first load settles.
    setFocus(false);

    const { savePrivacyCenterConsent } = await import("@mobile/pdpa/consentDecision");
    await act(async () => {
      await savePrivacyCenterConsent({ product_analytics: false }, { platformOS: "ios" });
    });
    expect(stored.get(DISMISSED_KEY)).toBe("1");

    view.rerender(createElement(HomeProbe, { homeSettled: true }));
    await flush();
    setFocus(true);
    await flush();
    await flush();
    expect(h.alert).not.toHaveBeenCalled();
  });

  it("a Privacy Center save whose audit write failed does not retire the prompt (F13)", async () => {
    mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    press(0, "Privacy Notice");
    setFocus(false);

    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 500 }));
    const { savePrivacyCenterConsent } = await import("@mobile/pdpa/consentDecision");
    await act(async () => {
      await savePrivacyCenterConsent({ product_analytics: true }, { platformOS: "ios" });
    });
    expect(stored.has(DISMISSED_KEY)).toBe(false);

    setFocus(true);
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
  });

  it("android defensive onDismiss > records nothing and asks again on the next focus", async () => {
    h.os = "android";
    mountHome();
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    act(() => {
      alertCall(0).options.onDismiss?.();
    });
    await flush();
    expect(consentBodies()).toHaveLength(0);
    expect(stored.has(DISMISSED_KEY)).toBe(false);

    setFocus(false);
    setFocus(true);
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
  });

  it("already decided under the current policy > never shows", async () => {
    storeDecidedRecord();
    mountHome();

    await flush();
    await flush();
    expect(h.alert).not.toHaveBeenCalled();
  });

  it("a decision stored under an older policy > asks again (hydration is awaited before the dismissed read)", async () => {
    storeDecidedRecord(CONSENT_POLICY_VERSION - 1);
    mountHome();

    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
  });

  it("while the app-open popup or the Terms notice is up > waits, then shows once they clear", async () => {
    const popup = {};
    setConsentPromptBlocker(popup, true);
    mountHome();

    await flush();
    await flush();
    expect(h.alert).not.toHaveBeenCalled();

    act(() => {
      setConsentPromptBlocker(popup, false);
    });
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
  });

  it("two Home mounts at once > still one alert", async () => {
    render(
      createElement(
        "div",
        null,
        createElement(HomeProbe, { homeSettled: true }),
        createElement(HomeProbe, { homeSettled: true }),
      ),
    );

    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("not focused (a deep link landed elsewhere) > stays silent and analytics stays off", async () => {
    h.focused = false;
    mountHome();

    await flush();
    await flush();
    expect(h.alert).not.toHaveBeenCalled();
  });

  it("web > never calls the OS alert (the web banner owns consent there)", async () => {
    h.os = "web";
    mountHome();

    await flush();
    await flush();
    expect(h.alert).not.toHaveBeenCalled();
  });
});

describe("CustomerCookieConsentBanner on native", () => {
  beforeEach(() => {
    stored.clear();
    _resetConsentCacheForTesting();
  });

  for (const os of ["ios", "android"] as const) {
    it(`${os} > renders nothing — the OS alert replaced the in-app sheet`, async () => {
      h.os = os;
      const view = render(
        createElement(CustomerCookieConsentBanner, { isDesktop: false }),
      );

      await flush();
      await flush();
      expect(view.queryByText(TITLE)).toBeNull();
      expect(view.queryByText("Allow analytics")).toBeNull();
      expect(view.queryByRole("alert")).toBeNull();
    });
  }
});

describe("native consent alert wiring (source)", () => {
  const appRoot = path.resolve(__dirname, "../..");
  const read = (relative: string) =>
    fs.readFileSync(path.join(appRoot, relative), "utf8");

  it("Home drives the alert off its first settled load", () => {
    expect(read("src/screens/CustomerHomeScreen.tsx")).toMatch(
      /useNativeConsentAlert\(\{\s*homeSettled:\s*brandCatalogStatus !== "loading"\s*\}\)/,
    );
  });

  it("the PDPA alert never touches ATT — ATT stays in front of rewarded ads only", () => {
    for (const file of [
      "src/pdpa/useNativeConsentAlert.ts",
      "src/pdpa/nativeConsentAlert.ts",
      "src/pdpa/consentDecision.ts",
      "src/pdpa/consentPromptBlockers.ts",
    ]) {
      const source = read(file);
      expect(source, file).not.toMatch(/expo-tracking-transparency/);
      expect(source, file).not.toMatch(/requestTrackingPermissionsAsync/);
      expect(source, file).not.toMatch(/getTrackingPermissionsAsync/);
    }
  });

  it("the Privacy Center routes every save through the decision helper", () => {
    const source = read("src/screens/CustomerPrivacyCenterScreen.tsx");
    expect(source).toMatch(/savePrivacyCenterConsent\(/);
    expect(source).not.toMatch(/void updateConsent\(/);
  });
});
