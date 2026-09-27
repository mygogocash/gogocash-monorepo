import { useEffect, useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Stress: the first click-out push pre-prompt host (Welcome & Get started D7)
 * under navigation during its check, app background/foreground churn, the
 * Android permission dialog pausing the app, and double taps on both answers.
 * Same harness as push-pre-prompt-sheet.render.test.tsx, plus a path bus so a
 * test can navigate (re-render with a new pathname) mid-check.
 *
 * Rules held here: the sheet only ever opens on Home; one return is one
 * chance and is never double-counted; the OS dialog opens once, only after
 * Turn on; each push_permission_* event fires once per answer.
 */

const h = vi.hoisted(() => ({
  os: "ios" as string,
  appStateListeners: new Set<(state: string) => void>(),
  welcomeV2: "live" as "live" | "hidden",
  permission: "undetermined" as string,
  consentDismissed: true,
  blocked: false,
  blockedListeners: new Set<() => void>(),
  onPeek: null as null | (() => void),
  /** While set, the permission peek waits for it: the check is mid-read. */
  peekGate: null as null | Promise<void>,
  events: [] as Array<[string, Record<string, unknown>]>,
  register: vi.fn(async (_locale: string) => "registered" as const),
  patch: vi.fn(async (_path: string, body: { push: boolean }) => ({
    email: { enabled: true },
    line: { enabled: false },
    push: { enabled: body.push },
  })),
  store: new Map<string, string>(),
  pathname: "/",
  pathListeners: new Set<(path: string) => void>(),
}));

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
    settled: true,
    source: "network",
    fetched: true,
  }),
}));
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ ready: true, isAuthed: true }),
}));
vi.mock("@mobile/push/pushRegistration", () => ({
  peekCurrentPlatformPushPermissionStatus: async () => {
    h.onPeek?.();
    if (h.peekGate) await h.peekGate;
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
  getNativeConsentAlertPhase: () => "idle",
}));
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
    useConsentPromptBlocker: () => undefined,
  };
});
vi.mock("@mobile/analytics/bus", () => ({
  trackClientEvent: (name: string, props: Record<string, unknown>) => {
    h.events.push([name, props]);
  },
}));
vi.mock("@mobile/consent/systemPermissionTelemetry", () => ({
  trackSystemPermissionOutcome: () => undefined,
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

/** Re-renders the host when the test navigates, as expo-router would. */
function NavigatingApp() {
  const [, setPath] = useState(h.pathname);
  useEffect(() => {
    const listener = (next: string) => setPath(next);
    h.pathListeners.add(listener);
    return () => {
      h.pathListeners.delete(listener);
    };
  }, []);
  return <FirstClickOutPushPrompt />;
}

/** Holds the next permission peek until the returned release is called. */
function holdPeek(): () => void {
  let release: () => void = () => undefined;
  h.peekGate = new Promise<void>((resolve) => {
    release = () => {
      h.peekGate = null;
      resolve();
    };
  });
  return () => release();
}

function navigate(path: string) {
  h.pathname = path;
  for (const listener of [...h.pathListeners]) listener(path);
}

async function flush(rounds = 5) {
  await act(async () => {
    for (let i = 0; i < rounds; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

function appState(next: string) {
  act(() => {
    for (const listener of [...h.appStateListeners]) listener(next);
  });
}

async function leaveAndReturn() {
  appState("background");
  appState("active");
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
  const view = render(<NavigatingApp />);
  await flush();
  return view;
}

function eventNames() {
  return h.events.map(([name]) => name);
}

beforeEach(() => {
  h.os = "ios";
  h.appStateListeners.clear();
  h.welcomeV2 = "live";
  h.permission = "undetermined";
  h.consentDismissed = true;
  h.blocked = false;
  h.blockedListeners.clear();
  h.onPeek = null;
  h.peekGate = null;
  h.events = [];
  h.register.mockClear();
  h.patch.mockClear();
  h.store.clear();
  h.pathname = "/";
  h.pathListeners.clear();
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

describe("push pre-prompt host under stress", () => {
  /*
   * The Home check reads the record, the OS permission and consent before it
   * decides. A member who taps into a shop during those reads is no longer on
   * Home: the sheet must not open over the shop. The return is not spent —
   * it asks when they come back to Home in the same visit.
   */
  it("never opens off Home when the member navigates away while the check is reading", async () => {
    await mount();
    await clickOut();
    const release = holdPeek();
    await leaveAndReturn();
    // The check is waiting on the OS permission read; the member taps a shop.
    act(() => navigate("/shop/brand-1"));
    await act(async () => release());
    await flush();

    expect(h.pathname).toBe("/shop/brand-1");
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(storedRecord().offers).toBe(0);
    expect(storedRecord().pendingClickOutAt).not.toBeNull();

    act(() => navigate("/"));
    await flush();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    expect(storedRecord()).toMatchObject({ offers: 1, pendingClickOutAt: null });
  });

  it("navigating away mid-check and then ending the visit spends the return without asking", async () => {
    await mount();
    await clickOut();
    const release = holdPeek();
    await leaveAndReturn();
    act(() => navigate("/shop/brand-1"));
    await act(async () => release());
    await flush();
    expect(screen.queryByText(TITLE)).toBeNull();

    appState("background");
    await flush();
    expect(storedRecord().pendingClickOutAt).toBeNull();
    appState("active");
    act(() => navigate("/"));
    await flush();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(storedRecord().offers).toBe(0);
  });

  it("five rapid background/foreground round trips after one click-out: one sheet, one offer", async () => {
    await mount();
    await clickOut();
    for (let i = 0; i < 5; i += 1) {
      appState("background");
      appState("active");
    }
    await flush();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    expect(storedRecord()).toMatchObject({ offers: 1, pendingClickOutAt: null });

    await leaveAndReturn();
    await leaveAndReturn();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    expect(storedRecord().offers).toBe(1);
  });

  it("double tap on Turn on: one OS request, one requested/granted pair", async () => {
    await mount();
    await clickOut();
    await leaveAndReturn();

    const turnOn = screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.turnOn });
    act(() => {
      turnOn.click();
      turnOn.click();
    });
    await flush();
    expect(h.register).toHaveBeenCalledTimes(1);
    expect(eventNames().filter((name) => name === "push_permission_requested")).toHaveLength(1);
    expect(eventNames().filter((name) => name === "push_permission_granted")).toHaveLength(1);
    expect(storedRecord().done).toBe(true);
  });

  it("Turn on then a stray Not now in the same frame: still exactly one OS request and done", async () => {
    await mount();
    await clickOut();
    await leaveAndReturn();

    const turnOn = screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.turnOn });
    const notNow = screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.notNow });
    act(() => {
      turnOn.click();
      notNow.click();
    });
    await flush();
    expect(h.register).toHaveBeenCalledTimes(1);
    expect(storedRecord().done).toBe(true);
  });

  it("double tap on Not now: closes once, no OS request, no event, offer counted once", async () => {
    await mount();
    await clickOut();
    await leaveAndReturn();

    const notNow = screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.notNow });
    act(() => {
      notNow.click();
      notNow.click();
    });
    await flush();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(h.register).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
    expect(storedRecord()).toMatchObject({ offers: 1, done: false });
  });

  it("the Android permission dialog pausing the app (background -> active) never re-opens the sheet", async () => {
    h.os = "android";
    let answer: (value: "registered") => void = () => undefined;
    h.register.mockImplementationOnce(
      () => new Promise<"registered">((resolve) => (answer = resolve)),
    );
    await mount();
    await clickOut();
    await leaveAndReturn();

    fireEvent.click(screen.getByRole("button", { name: PUSH_PRE_PROMPT_COPY.turnOn }));
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();

    await act(async () => answer("registered"));
    await flush();
    await leaveAndReturn();
    expect(screen.queryByText(TITLE)).toBeNull();
    expect(h.register).toHaveBeenCalledTimes(1);
    expect(eventNames().filter((name) => name === "push_permission_requested")).toHaveLength(1);
  });

  it("an overlay that arrives while the sheet is already up does not stack a second sheet or recount", async () => {
    await mount();
    await clickOut();
    await leaveAndReturn();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);

    act(() => {
      h.blocked = true;
      for (const listener of [...h.blockedListeners]) listener();
    });
    act(() => {
      h.blocked = false;
      for (const listener of [...h.blockedListeners]) listener();
    });
    await flush();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    expect(storedRecord().offers).toBe(1);
  });

  it("a malformed stored record reads as fresh and never throws into Home", async () => {
    h.store.set(FIRST_CLICK_OUT_PROMPT_STORAGE_KEY, "{not json");
    await mount();
    await clickOut();
    await leaveAndReturn();
    expect(screen.getAllByText(TITLE)).toHaveLength(1);
    expect(storedRecord().offers).toBe(1);
  });
});
