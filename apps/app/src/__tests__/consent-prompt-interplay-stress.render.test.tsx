import { createElement, type ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { bundledLegalDocuments } from "@mobile/legal/bundledLegalDocuments";

/*
 * Stress: the native first-run consent alert against everything else that can
 * be on screen at the same moment — the Terms re-acceptance notice (the real
 * LegalReacceptanceGate, including its status re-polls on AppState -> active),
 * the app-open popup and the guest "How cashback works" sheet (both report to
 * the same blocker set), app background/foreground churn, focus churn, a
 * stalled /pdpa/consent, and retry loops.
 *
 * The rule under test (native consent brief + Welcome brief §5): exactly one
 * prompt at a time. The Terms notice and the popup go first; the alert waits
 * until nothing else is up, then shows once. No answer is lost (a stalled save
 * surfaces the failure alert and can be retried) and nothing is counted twice
 * (one consent_shown per session, one audit POST per tap, analytics only once
 * the server confirmed the member's choice).
 *
 * Harness: same shape as native-consent-alert.render.test.tsx — react-native
 * re-exported with a switchable Platform.OS, an Alert.alert spy and a driveable
 * AppState; expo-router's useFocusEffect driven by a focus bus.
 */
const h = vi.hoisted(() => ({
  os: "ios" as string,
  alert: vi.fn(),
  push: vi.fn(),
  focused: true,
  focusListeners: new Set<(focused: boolean) => void>(),
  appStateListeners: new Set<(state: string) => void>(),
  secure: new Map<string, string>(),
  steps: [] as string[],
  get: vi.fn(),
  post: vi.fn(),
  authed: true,
  locale: "en" as "en" | "th",
  localeListeners: new Set<() => void>(),
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    Alert: { alert: h.alert },
    AppState: {
      currentState: "active",
      addEventListener: (_type: string, listener: (state: string) => void) => {
        h.appStateListeners.add(listener);
        return { remove: () => h.appStateListeners.delete(listener) };
      },
    },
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
    Link: ({ children, href }: { children: ReactNode; href: string }) =>
      React.createElement("a", { href }, children),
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

// A switchable language: `tc` changes identity on a switch, as the real
// LocaleProvider does, and Thai is marked so the test can see which language
// an alert was built in.
vi.mock("@mobile/i18n/useCopy", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/i18n/useCopy")>();
  const React = await vi.importActual<typeof import("react")>("react");
  const translators = {
    en: (english: string) => english,
    th: (english: string) => `[th] ${english}`,
  };
  return {
    ...actual,
    useCopy: () => {
      const [locale, setLocale] = React.useState(h.locale);
      React.useEffect(() => {
        const listener = () => setLocale(h.locale);
        h.localeListeners.add(listener);
        return () => {
          h.localeListeners.delete(listener);
        };
      }, []);
      return translators[locale];
    },
  };
});

vi.mock("@mobile/auth/referralStep", () => ({
  reportReferralStep: ({ step }: { step: string }) => {
    h.steps.push(step);
  },
}));

vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: h.authed }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({ _id: "u1", access_token: "t1" }),
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: "backend", apiUrl: "http://x" }),
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: h.get, post: h.post }),
}));
vi.mock("@mobile/legal/useRuntimeLegalDocument", () => ({
  useRuntimeLegalDocument: () => ({
    document: bundledLegalDocuments["terms-of-service"],
    refresh: vi.fn(),
    status: "ready",
  }),
}));
vi.mock("@mobile/observability/client", () => ({
  captureHandledException: vi.fn(),
}));

import { LegalReacceptanceGate } from "@mobile/legal/LegalReacceptanceGate";
import {
  _resetConsentCacheForTesting,
  readAnalyticsConsentGrantedSync,
} from "@mobile/pdpa/cookieConsentStorage";
import {
  isConsentPromptBlocked,
  resetConsentPromptBlockersForTests,
  setConsentPromptBlocker,
  useConsentPromptBlocker,
} from "@mobile/pdpa/consentPromptBlockers";
import {
  getNativeConsentAlertPhase,
  resetNativeConsentAlertForTests,
} from "@mobile/pdpa/nativeConsentAlert";
import { useNativeConsentAlert } from "@mobile/pdpa/useNativeConsentAlert";

const DISMISSED_KEY = "pdpa_consent_banner_dismissed_v1";
const TITLE = "We use in-app analytics to improve GoGoCash.";
const SAVE_FAILED =
  "We could not save your choice. Check your connection and try again.";

const terms = bundledLegalDocuments["terms-of-service"];
const REQUIRED = {
  required: true,
  grandfathered: false,
  current: terms,
  accepted: {
    version: "2.1",
    contentSha256: "b".repeat(64),
    acceptedAt: "2026-07-01T00:00:00.000Z",
  },
};
const NOT_REQUIRED = {
  required: false,
  grandfathered: false,
  current: terms,
  accepted: {
    version: terms.version,
    contentSha256: terms.contentSha256,
    acceptedAt: "2026-09-01T01:00:00.000Z",
  },
};

type AlertButton = { text: string; style?: string; onPress?: () => void };
type AlertOptions = { cancelable?: boolean; onDismiss?: () => void };

/** Another overlay on Home that reports while visible (popup, guest sheet). */
function OverlayProbe({ active }: { active: boolean }) {
  useConsentPromptBlocker(active);
  return null;
}

function HomeProbe({
  homeSettled,
  overlay = false,
}: {
  homeSettled: boolean;
  overlay?: boolean;
}) {
  useNativeConsentAlert({ homeSettled });
  return createElement(OverlayProbe, { active: overlay });
}

function tree(props: { homeSettled: boolean; overlay?: boolean }) {
  return createElement(
    LegalReacceptanceGate,
    null,
    createElement(HomeProbe, props),
  );
}

async function flush(rounds = 3) {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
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

function switchLanguage(next: "en" | "th") {
  h.locale = next;
  act(() => {
    for (const listener of [...h.localeListeners]) listener();
  });
}

function appState(next: string) {
  act(() => {
    for (const listener of [...h.appStateListeners]) listener(next);
  });
}

function consentPosts() {
  return vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([url]) => String(url).includes("/pdpa/consent"));
}

const stored = {
  get(key: string): string | undefined {
    return window.localStorage.getItem(key) ?? h.secure.get(key);
  },
  has(key: string): boolean {
    return stored.get(key) !== undefined;
  },
  clear() {
    window.localStorage.clear();
    h.secure.clear();
  },
};

/** A status request the test answers later. */
function deferredStatus() {
  let resolve: (value: unknown) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  h.os = "ios";
  h.alert.mockReset();
  h.push.mockReset();
  h.focused = true;
  h.focusListeners.clear();
  h.appStateListeners.clear();
  h.steps.length = 0;
  h.authed = true;
  h.locale = "en";
  h.localeListeners.clear();
  h.get.mockReset();
  h.post.mockReset();
  h.get.mockResolvedValue(NOT_REQUIRED);
  h.post.mockResolvedValue({ recorded: true });
  stored.clear();
  _resetConsentCacheForTesting();
  resetNativeConsentAlertForTests();
  resetConsentPromptBlockersForTests();
  vi.mocked(globalThis.fetch).mockReset();
  vi.mocked(globalThis.fetch).mockResolvedValue(
    new Response(JSON.stringify({ recorded: true }), { status: 200 }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  resetNativeConsentAlertForTests();
  resetConsentPromptBlockersForTests();
});

describe("consent alert x Terms notice x overlays: one prompt at a time", () => {
  it("Terms required + popup + consent pending at once: Terms and popup first, then exactly one alert", async () => {
    h.get.mockResolvedValue(REQUIRED);
    const popup = {};
    setConsentPromptBlocker(popup, true);
    render(tree({ homeSettled: true }));

    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );
    await flush();
    expect(h.alert).not.toHaveBeenCalled();

    // The popup closes; the Terms notice is still up.
    act(() => setConsentPromptBlocker(popup, false));
    await flush();
    expect(h.alert).not.toHaveBeenCalled();
    expect(isConsentPromptBlocked()).toBe(true);

    // Not now on the Terms notice (a recorded decline) clears the last blocker.
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
    expect(alertCall(0).title).toBe(TITLE);
    expect(h.post).toHaveBeenCalledTimes(1);
    expect(h.steps).toEqual(["consent_shown"]);

    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("accepting the Terms (instead of declining) also releases the alert exactly once", async () => {
    h.get.mockResolvedValue(REQUIRED);
    h.post.mockResolvedValue(NOT_REQUIRED);
    render(tree({ homeSettled: true }));

    await waitFor(() =>
      expect(screen.getByTestId("legal-reacceptance-notice")).toBeTruthy(),
    );
    expect(h.alert).not.toHaveBeenCalled();

    const accept = screen.getByRole("button", { name: "Accept now" });
    fireEvent.click(accept);
    fireEvent.click(accept);
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    // The double tap records one acceptance.
    expect(h.post).toHaveBeenCalledTimes(1);
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("rapid background/foreground while the Terms status is in flight never lets the alert slip in", async () => {
    const answers: Array<ReturnType<typeof deferredStatus>> = [];
    h.get.mockImplementation(() => {
      const next = deferredStatus();
      answers.push(next);
      return next.promise;
    });
    render(tree({ homeSettled: true }));
    await flush();
    expect(isConsentPromptBlocked()).toBe(true);

    // Five quick round trips: every return re-polls the status.
    for (let i = 0; i < 5; i += 1) {
      appState("background");
      appState("active");
      await flush(1);
      expect(h.alert).not.toHaveBeenCalled();
      expect(isConsentPromptBlocked()).toBe(true);
    }

    // Stale answers (superseded polls) settle first and must not release it.
    await act(async () => {
      for (const answer of answers.slice(0, -1)) answer.resolve(NOT_REQUIRED);
    });
    await flush();
    expect(h.alert).not.toHaveBeenCalled();

    await act(async () => {
      answers[answers.length - 1]?.resolve(NOT_REQUIRED);
    });
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("app churn while the alert is open: no second alert, and the answer lands once", async () => {
    render(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    for (let i = 0; i < 4; i += 1) {
      appState("background");
      appState("active");
      await flush(1);
    }
    expect(h.alert).toHaveBeenCalledTimes(1);

    press(0, "Essential only");
    await waitFor(() => expect(stored.get(DISMISSED_KEY)).toBe("1"));
    expect(consentPosts()).toHaveLength(1);
    expect(getNativeConsentAlertPhase()).toBe("resolved");

    appState("background");
    appState("active");
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("an offline Terms status (fetch fails) does not lock the consent prompt out", async () => {
    h.get.mockRejectedValue(new TypeError("Network request failed"));
    render(tree({ homeSettled: true }));

    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId("legal-reacceptance-notice")).toBeNull();
  });

  it("a guest (no Terms gate) gets the alert once Home settles, with no status request at all", async () => {
    h.authed = false;
    const view = render(tree({ homeSettled: false }));
    await flush();
    expect(h.alert).not.toHaveBeenCalled();

    view.rerender(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    expect(h.get).not.toHaveBeenCalled();
  });

  /*
   * A Home child overlay (the app-open popup, the guest "How cashback works"
   * sheet) starts reporting in the SAME commit that Home settles. Child effects
   * run before the parent's, so the blocker is already set when the alert's
   * effect runs — the alert must read the live blocker set, not the snapshot
   * its render captured, or it lands on top of the overlay.
   */
  it("an overlay that starts reporting in the same commit Home settles still holds the alert", async () => {
    h.authed = false;
    const view = render(tree({ homeSettled: false, overlay: false }));
    await flush();
    expect(h.alert).not.toHaveBeenCalled();

    view.rerender(tree({ homeSettled: true, overlay: true }));
    await flush();
    expect(isConsentPromptBlocked()).toBe(true);
    expect(h.alert).not.toHaveBeenCalled();

    view.rerender(tree({ homeSettled: true, overlay: false }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
  });

  it("overlays flickering on and off (popup, sheet, re-poll) end with exactly one alert", async () => {
    h.authed = false;
    const view = render(tree({ homeSettled: true, overlay: true }));
    await flush();
    const popup = {};
    for (let i = 0; i < 6; i += 1) {
      // Hand-over: the next overlay starts reporting before the previous one
      // stops, so at every moment at least one reports and nothing presents.
      if (i % 2 === 0) {
        act(() => setConsentPromptBlocker(popup, true));
        view.rerender(tree({ homeSettled: true, overlay: false }));
      } else {
        view.rerender(tree({ homeSettled: true, overlay: true }));
        act(() => setConsentPromptBlocker(popup, false));
      }
      await flush(1);
      expect(h.alert).not.toHaveBeenCalled();
    }
    // Loop ends with the sheet reporting and the popup off.
    view.rerender(tree({ homeSettled: true, overlay: false }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });
});

describe("consent alert focus and remount churn", () => {
  beforeEach(() => {
    h.authed = false;
  });

  it("ten blur/focus flips during the hydration read still end in one alert", async () => {
    render(tree({ homeSettled: true }));
    for (let i = 0; i < 10; i += 1) {
      setFocus(false);
      setFocus(true);
    }
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(h.steps).toEqual(["consent_shown"]);
  });

  it("a Home remount while the alert is open does not stack a second alert; the open one still decides", async () => {
    const first = render(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    first.unmount();

    render(tree({ homeSettled: true }));
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);

    press(0, "Allow analytics");
    await waitFor(() => expect(stored.get(DISMISSED_KEY)).toBe("1"));
    expect(consentPosts()).toHaveLength(1);
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("re-render storms (new props every frame) never present twice", async () => {
    const view = render(tree({ homeSettled: true }));
    for (let i = 0; i < 20; i += 1) {
      view.rerender(tree({ homeSettled: true }));
    }
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    for (let i = 0; i < 20; i += 1) {
      view.rerender(tree({ homeSettled: true }));
    }
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("language switch while the alert waits: it presents once, in the language current at that moment", async () => {
    const popup = {};
    setConsentPromptBlocker(popup, true);
    render(tree({ homeSettled: true }));
    await flush();
    switchLanguage("th");
    switchLanguage("en");
    switchLanguage("th");
    await flush();
    expect(h.alert).not.toHaveBeenCalled();

    act(() => setConsentPromptBlocker(popup, false));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    expect(alertCall(0).title).toBe(`[th] ${TITLE}`);
    expect(alertCall(0).buttons.map((b) => b.text)).toContain("[th] Allow analytics");
  });

  it("language switches while the alert is open never stack a second alert; the answer still lands once", async () => {
    render(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    for (const next of ["th", "en", "th", "en"] as const) switchLanguage(next);
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);

    press(0, "Allow analytics");
    await waitFor(() => expect(stored.get(DISMISSED_KEY)).toBe("1"));
    expect(consentPosts()).toHaveLength(1);
    switchLanguage("th");
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  it("Privacy Notice, then a Terms re-poll lands while away: back on Home the alert waits for it, then shows once", async () => {
    h.authed = true;
    render(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    press(0, "Privacy Notice");
    setFocus(false);

    const pending = deferredStatus();
    h.get.mockImplementation(() => pending.promise);
    appState("active");
    await flush();
    expect(isConsentPromptBlocked()).toBe(true);

    setFocus(true);
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);

    await act(async () => pending.resolve(NOT_REQUIRED));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
    expect(alertCall(1).title).toBe(TITLE);
    expect(h.steps).toEqual(["consent_shown"]);
  });
});

describe("consent save failures, timeouts and retries", () => {
  beforeEach(() => {
    h.authed = false;
  });

  it("a persistent failure: each attempt shows one failure alert, nothing is dismissed, analytics stays off", async () => {
    vi.mocked(globalThis.fetch).mockResolvedValue(new Response(null, { status: 503 }));
    render(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    let calls = 1;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      press(calls - 1, attempt % 2 === 0 ? "Allow analytics" : "Essential only");
      await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(calls + 1));
      expect(alertCall(calls).message).toBe(SAVE_FAILED);
      calls += 1;
      press(calls - 1, "Try again");
      await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(calls + 1));
      expect(alertCall(calls).title).toBe(TITLE);
      calls += 1;
    }

    expect(consentPosts()).toHaveLength(3);
    expect(stored.has(DISMISSED_KEY)).toBe(false);
    expect(readAnalyticsConsentGrantedSync()).toBe(false);
    // "Reached the prompt" is once per session, however many retries.
    expect(h.steps.filter((step) => step === "consent_shown")).toHaveLength(1);
  });

  it("analytics turns on only after the server confirmed Allow — never while the POST is in flight", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.mocked(globalThis.fetch).mockImplementation(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    render(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));
    expect(readAnalyticsConsentGrantedSync()).toBe(false);

    press(0, "Allow analytics");
    await flush();
    expect(consentPosts()).toHaveLength(1);
    expect(readAnalyticsConsentGrantedSync()).toBe(false);
    expect(stored.has(DISMISSED_KEY)).toBe(false);

    await act(async () => {
      answer(new Response(JSON.stringify({ recorded: true }), { status: 200 }));
    });
    await waitFor(() => expect(stored.get(DISMISSED_KEY)).toBe("1"));
    expect(readAnalyticsConsentGrantedSync()).toBe(true);
    expect(h.alert).toHaveBeenCalledTimes(1);
  });

  /*
   * The alert closes on the tap and Home is usable while the POST is in
   * flight (up to the POST timeout). A member who moves on — to /login via
   * "Sign up free", or the app-open popup lands — must not get the
   * save-failure alert on top of that screen or overlay. It waits for a
   * focused, unblocked Home like the prompt itself, and still appears once.
   */
  it("a save that fails after the member left Home: the failure alert waits for Home, then shows once", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.mocked(globalThis.fetch).mockImplementation(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    render(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    press(0, "Allow analytics");
    await flush();
    setFocus(false);
    await act(async () => answer(new Response(null, { status: 503 })));
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);
    expect(stored.has(DISMISSED_KEY)).toBe(false);

    setFocus(true);
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
    expect(alertCall(1).message).toBe(SAVE_FAILED);
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(2);
  });

  it("a save that fails while another overlay is up: the failure alert waits for it to close", async () => {
    let answer: (response: Response) => void = () => undefined;
    vi.mocked(globalThis.fetch).mockImplementation(
      () => new Promise<Response>((resolve) => (answer = resolve)),
    );
    render(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    press(0, "Essential only");
    await flush();
    const popup = {};
    act(() => setConsentPromptBlocker(popup, true));
    await act(async () => answer(new Response(null, { status: 500 })));
    await flush();
    expect(h.alert).toHaveBeenCalledTimes(1);

    act(() => setConsentPromptBlocker(popup, false));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(2));
    expect(alertCall(1).message).toBe(SAVE_FAILED);
    // Try again from the failure alert asks the question again, once.
    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ recorded: true }), { status: 200 }),
    );
    press(1, "Try again");
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(3));
    expect(alertCall(2).title).toBe(TITLE);
  });

  /*
   * React Native's Android networking has no default timeout (OkHttp built
   * with 0 = infinite) and iOS waits 60 s. A /pdpa/consent POST that never
   * answers used to leave the alert phase at "saving" for the whole session:
   * the member tapped Allow, the alert closed, and nothing ever said the
   * choice was not saved or offered Try again.
   */
  it("a stalled /pdpa/consent POST fails within 15 s: the failure alert appears and Try again re-asks", async () => {
    vi.mocked(globalThis.fetch).mockImplementation(
      (_url, init) =>
        new Promise<Response>((_resolve, reject) => {
          const signal = (init as RequestInit | undefined)?.signal;
          signal?.addEventListener("abort", () =>
            reject(new DOMException("Aborted", "AbortError")),
          );
        }),
    );
    render(tree({ homeSettled: true }));
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(1));

    vi.useFakeTimers();
    press(0, "Allow analytics");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
    });
    vi.useRealTimers();
    await flush();

    expect(h.alert).toHaveBeenCalledTimes(2);
    expect(alertCall(1).message).toBe(SAVE_FAILED);
    expect(stored.has(DISMISSED_KEY)).toBe(false);
    expect(readAnalyticsConsentGrantedSync()).toBe(false);

    vi.mocked(globalThis.fetch).mockResolvedValue(
      new Response(JSON.stringify({ recorded: true }), { status: 200 }),
    );
    press(1, "Try again");
    await waitFor(() => expect(h.alert).toHaveBeenCalledTimes(3));
    press(2, "Essential only");
    await waitFor(() => expect(stored.get(DISMISSED_KEY)).toBe("1"));
    expect(h.alert).toHaveBeenCalledTimes(3);
  });
});
