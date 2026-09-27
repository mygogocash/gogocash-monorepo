import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Welcome & Get started D7 (owner 2026-09-27): the push pre-prompt appears
 * the first time the member comes back to the app after a cashback click-out,
 * behind app-chrome `feature.welcome_v2`, and the OS dialog opens only after
 * "Turn on". Policy details are pinned in first-click-out-prompt.test.ts; this
 * file proves the host wiring: AppState return, gates, storage, telemetry.
 */

const h = vi.hoisted(() => ({
  os: "ios" as string,
  appStateListeners: new Set<(state: string) => void>(),
  welcomeV2: "live" as "live" | "hidden",
  chromeSettled: true,
  authed: true,
  permission: "undetermined" as string,
  consentDismissed: true,
  consentPhase: "idle" as string,
  blocked: false,
  blockedListeners: new Set<() => void>(),
  reportingBlocker: false,
  /** Runs while the host reads the OS permission, mid-evaluation. */
  onPeek: null as null | (() => void),
  events: [] as Array<[string, Record<string, unknown>]>,
  outcomes: [] as Array<Record<string, unknown>>,
  register: vi.fn(async (_locale: string) => "registered" as const),
  patch: vi.fn(async (_path: string, body: { push: boolean }) => ({
    email: { enabled: true },
    line: { enabled: false },
    push: { enabled: body.push },
  })),
  store: new Map<string, string>(),
  pathname: "/",
}));

// The sheet asks on Home only; the member's return lands wherever they left.
vi.mock("expo-router", () => ({
  usePathname: () => h.pathname,
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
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

vi.mock("@mobile/navigation/appChrome", () => ({
  useSessionAppChromeStatus: () => ({
    chrome: { features: { welcome_v2: h.welcomeV2 } },
    settled: h.chromeSettled,
  }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: h.authed }),
}));
vi.mock("@mobile/push/pushRegistration", () => ({
  peekCurrentPlatformPushPermissionStatus: async () => {
    h.onPeek?.();
    return h.permission;
  },
  requestCurrentPlatformPushRegistration: h.register,
  unregisterCurrentPlatformPushDevice: async () => true,
}));
vi.mock("@mobile/push/pushDeviceRegistry", () => ({
  readServerPushPreferenceEnabled: async () => false,
}));
vi.mock("@mobile/pdpa/cookieConsentStorage", () => ({
  initConsentStoreAsync: async () => undefined,
  readCookieConsentDismissed: async () => h.consentDismissed,
}));
vi.mock("@mobile/pdpa/nativeConsentAlert", () => ({
  getNativeConsentAlertPhase: () => h.consentPhase,
}));
// Other overlays (the Terms gate and its status re-poll, the consent alert's
// other blockers) report here; the host's own sheet is `reportingBlocker`.
vi.mock("@mobile/pdpa/consentPromptBlockers", async () => {
  const { useSyncExternalStore } =
    await vi.importActual<typeof import("react")>("react");
  const subscribe = (listener: () => void) => {
    h.blockedListeners.add(listener);
    return () => {
      h.blockedListeners.delete(listener);
    };
  };
  return {
    isConsentPromptBlocked: () => h.blocked,
    useConsentPromptBlocked: () =>
      useSyncExternalStore(subscribe, () => h.blocked, () => h.blocked),
    useConsentPromptBlocker: (active: boolean) => {
      h.reportingBlocker = active;
    },
  };
});
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (name: string, props: Record<string, unknown>) => {
    h.events.push([name, props]);
  },
}));
vi.mock("@mobile/consent/systemPermissionTelemetry", () => ({
  trackSystemPermissionOutcome: (input: Record<string, unknown>) => {
    h.outcomes.push(input);
  },
}));
vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({ get: vi.fn(), patch: h.patch }),
}));
vi.mock("@mobile/auth/mobileSessionSnapshotCache", () => ({
  readMobileSessionSnapshotCache: () => ({ access_token: "token", _id: "member-1" }),
}));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ apiUrl: "https://api.test", accountDataSource: "backend" }),
}));

import {
  FIRST_CLICK_OUT_PROMPT_STORAGE_KEY,
  PUSH_PRE_PROMPT_COPY,
  noteCashbackClickOut,
  parseFirstClickOutPromptRecord,
  resetCashbackClickOutSignalForTests,
} from "@mobile/push/firstClickOutPrompt";
import {
  FirstClickOutPushPrompt,
  resetFirstClickOutPushPromptForTests,
} from "@mobile/push/v2/PushPrePromptSheet";

const TITLE = PUSH_PRE_PROMPT_COPY.title;

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

/** Another overlay starts or stops reporting, as the Terms gate does. */
function setBlocked(next: boolean) {
  h.blocked = next;
  for (const listener of [...h.blockedListeners]) listener();
}

async function leaveAndReturn() {
  act(() => {
    for (const listener of [...h.appStateListeners]) listener("background");
  });
  act(() => {
    for (const listener of [...h.appStateListeners]) listener("active");
  });
  await flush();
}

async function clickOut(at = Date.now()) {
  act(() => {
    noteCashbackClickOut(at);
  });
  await flush();
}

function storedRecord() {
  return parseFirstClickOutPromptRecord(h.store.get(FIRST_CLICK_OUT_PROMPT_STORAGE_KEY));
}

async function mount() {
  const view = render(<FirstClickOutPushPrompt />);
  await flush();
  return view;
}

beforeEach(() => {
  h.os = "ios";
  h.appStateListeners.clear();
  h.welcomeV2 = "live";
  h.chromeSettled = true;
  h.authed = true;
  h.permission = "undetermined";
  h.consentDismissed = true;
  h.consentPhase = "idle";
  h.blocked = false;
  h.blockedListeners.clear();
  h.onPeek = null;
  h.events = [];
  h.outcomes = [];
  h.register.mockClear();
  h.patch.mockClear();
  h.store.clear();
  h.pathname = "/";
  resetCashbackClickOutSignalForTests();
  resetFirstClickOutPushPromptForTests({
    getItem: (key) => h.store.get(key) ?? null,
    setItem: (key, value) => {
      h.store.set(key, value);
    },
  });
});

afterEach(() => {
  resetFirstClickOutPushPromptForTests(null);
});

describe("first click-out push pre-prompt host", () => {
  it("never appears on a return that followed no click-out", async () => {
    await mount();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(h.register).not.toHaveBeenCalled();
  });

  it("appears when the member comes back from their first click-out, without asking the OS yet", async () => {
    await mount();
    await clickOut();
    expect(screen.queryByText(TITLE)).toBeNull();
    await leaveAndReturn();
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.getByText(PUSH_PRE_PROMPT_COPY.previewTitle)).toBeTruthy();
    expect(screen.getByText(PUSH_PRE_PROMPT_COPY.footnote)).toBeTruthy();
    expect(screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.turnOn })).toBeTruthy();
    expect(screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.notNow })).toBeTruthy();
    expect(h.register).not.toHaveBeenCalled();
    expect(storedRecord()).toMatchObject({ offers: 1, pendingClickOutAt: null });
    // The consent alert and other prompts wait while the sheet is up.
    expect(h.reportingBlocker).toBe(true);
  });

  it("gives Turn on and Not now equal weight: same size, shape, fill and type", async () => {
    await mount();
    await clickOut();
    await leaveAndReturn();
    const turnOn = screen.getByTestId("push-pre-prompt-turn-on");
    const notNow = screen.getByTestId("push-pre-prompt-not-now");
    expect(turnOn.className).toBe(notNow.className);
    expect(turnOn.getAttribute("style")).toBe(notNow.getAttribute("style"));
    const turnOnLabel = screen.getByText(PUSH_PRE_PROMPT_COPY.turnOn);
    const notNowLabel = screen.getByText(PUSH_PRE_PROMPT_COPY.notNow);
    expect(turnOnLabel.className).toBe(notNowLabel.className);
    expect(turnOnLabel.getAttribute("style")).toBe(notNowLabel.getAttribute("style"));
  });

  it("closes on Not now without touching the OS permission, and does not come back within 7 days", async () => {
    await mount();
    await clickOut();
    await leaveAndReturn();
    fireEvent.click(screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.notNow }));
    await flush();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(h.register).not.toHaveBeenCalled();

    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it("asks the OS only after Turn on, saves the push preference and reports first_click_out", async () => {
    await mount();
    await clickOut();
    await leaveAndReturn();
    fireEvent.click(screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.turnOn }));
    await flush();
    expect(h.register).toHaveBeenCalledTimes(1);
    expect(h.patch).toHaveBeenCalledWith(
      "/notifications/preferences",
      { push: true },
      undefined,
      expect.anything(),
    );
    expect(h.events).toContainEqual([
      "push_permission_requested",
      { prompt_context: "first_click_out", is_reprompt: false },
    ]);
    expect(h.events).toContainEqual([
      "push_permission_granted",
      { prompt_context: "first_click_out", is_reprompt: false },
    ]);
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(storedRecord().done).toBe(true);
  });

  it("stays dark and writes nothing while Welcome 2.0 is off for the market", async () => {
    h.welcomeV2 = "hidden";
    await mount();
    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(h.store.size).toBe(0);
  });

  it("never shares a session with the analytics consent alert", async () => {
    h.consentPhase = "resolved";
    await mount();
    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it("waits while consent is unanswered or another prompt is on screen", async () => {
    h.consentDismissed = false;
    await mount();
    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();

    h.consentDismissed = true;
    act(() => setBlocked(true));
    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it("does not ask when the OS permission is already decided", async () => {
    h.permission = "granted";
    await mount();
    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it("spends a click-out left by an earlier session at launch, without asking", async () => {
    // Stale: the member shopped days ago and the OS closed the app since.
    h.store.set(
      FIRST_CLICK_OUT_PROMPT_STORAGE_KEY,
      JSON.stringify({
        pendingClickOutAt: Date.now() - 3 * 24 * 60 * 60 * 1000,
        offers: 0,
        lastOfferAt: null,
        done: false,
      }),
    );
    await mount();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(storedRecord()).toMatchObject({ pendingClickOutAt: null, offers: 0 });

    // A later foreground in the same session is not a return from that shop.
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(h.register).not.toHaveBeenCalled();
  });

  it("waits for Home when the return lands on the shop screen, in the same visit", async () => {
    h.pathname = "/shop/abc123";
    const view = await mount();
    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
    // Not spent yet: the member is still on the visit that followed the shop.
    expect(storedRecord().pendingClickOutAt).not.toBeNull();

    h.pathname = "/";
    view.rerender(<FirstClickOutPushPrompt />);
    await flush();
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(storedRecord()).toMatchObject({ offers: 1, pendingClickOutAt: null });
  });

  it("spends the return when that visit ends before reaching Home", async () => {
    h.pathname = "/shop/abc123";
    const view = await mount();
    await clickOut();
    await leaveAndReturn();
    // Away again (say, to LINE) and back, still without a new click-out.
    await leaveAndReturn();
    expect(storedRecord().pendingClickOutAt).toBeNull();

    h.pathname = "/";
    view.rerender(<FirstClickOutPushPrompt />);
    await flush();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it("never asks over a consent or Terms prompt, even on Home, and keeps the return until it closes", async () => {
    setBlocked(true);
    await mount();
    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
    // Deferred, not spent: the prompt on screen is not the member's answer.
    expect(storedRecord()).toMatchObject({ offers: 0 });
    expect(storedRecord().pendingClickOutAt).not.toBeNull();

    // The visit ends with the prompt still up: that return is spent.
    await leaveAndReturn();
    act(() => setBlocked(false));
    await flush();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(storedRecord()).toMatchObject({ offers: 0 });
  });

  it("is not used up by the Terms gate's own re-poll on the return to Home", async () => {
    await mount();
    // LegalReacceptanceGate re-polls on AppState -> active: `loading` holds
    // the consent blockers until the status answer arrives.
    h.appStateListeners.add((state) => {
      if (state === "active") setBlocked(true);
    });
    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(storedRecord().pendingClickOutAt).not.toBeNull();
    expect(storedRecord().offers).toBe(0);

    // Re-poll done, no Terms notice: the same Home focus asks, once.
    act(() => setBlocked(false));
    await flush();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    expect(storedRecord()).toMatchObject({ offers: 1, pendingClickOutAt: null });

    fireEvent.click(screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.notNow }));
    await flush();
    act(() => setBlocked(true));
    act(() => setBlocked(false));
    await flush();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(storedRecord().offers).toBe(1);
  });

  it("is not used up when the re-poll starts while the host is already checking", async () => {
    await mount();
    await clickOut();
    // The block lands after the Home check began but before it decided.
    h.onPeek = () => {
      h.onPeek = null;
      setBlocked(true);
    };
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(storedRecord().pendingClickOutAt).not.toBeNull();
    expect(storedRecord().offers).toBe(0);

    act(() => setBlocked(false));
    await flush();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    expect(storedRecord()).toMatchObject({ offers: 1, pendingClickOutAt: null });
  });

  it("is native-only", async () => {
    h.os = "web";
    await mount();
    await clickOut();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
  });
});
