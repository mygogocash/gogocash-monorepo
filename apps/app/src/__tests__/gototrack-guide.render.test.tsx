import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { AppState } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const chrome = vi.hoisted(() => ({ gototrack: "live" as "live" | "hidden" }));
// Only the engine is faked, so the real kit button, policy table and handlers run.
const moment = vi.hoisted(() => vi.fn(async (_kind: string) => {}));
vi.mock("@mobile/lib/haptics", () => ({ haptics: { moment } }));

// The market's app chrome (Country OS): only the GoGoTrack switch matters here.
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  const { COMPILED_DEFAULT_APP_CHROME } = await import("@gogocash/contracts");
  return {
    ...actual,
    useSessionAppChrome: () => ({
      ...COMPILED_DEFAULT_APP_CHROME,
      features: { ...COMPILED_DEFAULT_APP_CHROME.features, gototrack: chrome.gototrack },
    }),
  };
});

import { ApiError } from "@mobile/api/client";
import { ToastProvider } from "@mobile/components/Toast";
import type { GoGoTrackDetector } from "@mobile/gototrack/detector";
import * as telemetry from "@mobile/gototrack/telemetry";
import {
  GoGoTrackGuideScreen,
  type GoGoTrackGuideApi,
  type GoGoTrackGuideScreenProps,
} from "@mobile/screens/guide/gototrack/GoGoTrackGuideScreen";
import { GOTOTRACK_GUIDE_COPY as COPY } from "@mobile/screens/guide/gototrack/gototrackGuideCopy";

/*
 * The GoGoTrack page (design approved 2026-10-23): one page, one clear call to
 * action. These pin the behaviour behind the boards: Turn on sets the server
 * opt-in deliberately, the allow sheet waits for the member to come back from
 * Android settings, the reminder switch asks for notifications and shows the
 * real state, Turn off clears everything, and the kill switch and loading are
 * honest. Device behaviour of Usage Access and notifications needs a real
 * Android build; here the native detector is a fake.
 */

type Phone = { usageAccess: boolean; notifications: boolean };

function fakeDetector(phone: Phone): GoGoTrackDetector {
  return {
    isAndroidSupported: () => true,
    hasUsageAccessPermission: vi.fn(async () => phone.usageAccess),
    openUsageAccessSettings: vi.fn(async () => undefined),
    hasNotificationListenerPermission: vi.fn(async () => false),
    openNotificationListenerSettings: vi.fn(async () => undefined),
    getCurrentForegroundPackage: vi.fn(async () => null),
    startDetection: vi.fn(async () => undefined),
    stopDetection: vi.fn(async () => undefined),
    hasNotificationPermission: vi.fn(async () => phone.notifications),
    requestNotificationPermission: vi.fn(async () => phone.notifications),
    openNotificationSettings: vi.fn(async () => undefined),
    syncBackgroundPromptConfig: vi.fn(async () => undefined),
  };
}

const MERCHANTS = [
  { merchant_id: "m-shopee", merchant_name: "Shopee", android_packages: ["com.shopee.th"], cashback_rate: "18.13%" },
  { merchant_id: "m-lazada", merchant_name: "Lazada", android_packages: ["com.lazada.android"], cashback_rate: "6%" },
  { merchant_id: "m-agoda", merchant_name: "Agoda", android_packages: ["com.agoda.mobile"], cashback_rate: "7%" },
  { merchant_id: "m-klook", merchant_name: "Klook", android_packages: ["com.klook"], cashback_rate: "5%" },
  { merchant_id: "m-gother", merchant_name: "Gother", android_packages: [], cashback_rate: "4%" },
];

function fakeApi(settings: Record<string, unknown>, timeline: unknown = { activations: [], detections: [] }) {
  return {
    getMerchants: vi.fn(async () => MERCHANTS),
    getSettings: vi.fn(async () => settings),
    getTimeline: vi.fn(async () => timeline),
    updateSettings: vi.fn(async () => ({})),
  } satisfies GoGoTrackGuideApi;
}

const appStateHandlers = new Set<(state: string) => void>();

function renderPage(props: GoGoTrackGuideScreenProps) {
  return render(
    createElement(ToastProvider, {}, createElement(GoGoTrackGuideScreen, { androidApiLevel: 34, capabilityOverride: "automatic", ...props })),
  );
}

/** The member returns from Android settings: the app becomes active again. */
async function comeBack() {
  await act(async () => {
    for (const handler of [...appStateHandlers]) handler("active");
    await new Promise((done) => setTimeout(done, 0));
  });
}

beforeEach(() => {
  appStateHandlers.clear();
  vi.spyOn(AppState, "addEventListener").mockImplementation(((_type: string, handler: (state: string) => void) => {
    appStateHandlers.add(handler);
    return { remove: () => appStateHandlers.delete(handler) };
  }) as never);
});

afterEach(() => {
  chrome.gototrack = "live";
  vi.restoreAllMocks();
});

describe("GoGoTrack page · Off", () => {
  it("given not turned on > then the drawn Off board with one Turn on button", async () => {
    renderPage({ api: fakeApi({ enabled: false }), detector: fakeDetector({ notifications: true, usageAccess: false }) });

    await screen.findByTestId("gototrack-guide-off");
    expect(screen.getByText(COPY.offTitle)).toBeTruthy();
    expect(screen.getByText(COPY.offBody)).toBeTruthy();
    expect(screen.getByText(COPY.step1)).toBeTruthy();
    expect(screen.getByText(COPY.step2)).toBeTruthy();
    expect(screen.getByText(COPY.step3)).toBeTruthy();
    expect(screen.getByText(COPY.privacy)).toBeTruthy();
    expect(screen.getByText(COPY.turnOnNote)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: COPY.turnOn })).toHaveLength(1);
    // Four shops GoGoTrack can spot: three marks, then "+1 shops".
    await screen.findByText("+1 shops");
    expect(screen.getByText(COPY.seeShops)).toBeTruthy();
  });

  it("Turn on > given Usage Access already granted > then one deliberate opt-in write (with the reminder, notifications allowed) and the On board", async () => {
    const api = fakeApi({ enabled: false });
    renderPage({ api, detector: fakeDetector({ notifications: true, usageAccess: true }) });

    fireEvent.click(await screen.findByRole("button", { name: COPY.turnOn }));

    await waitFor(() =>
      expect(api.updateSettings).toHaveBeenCalledWith({ backgroundPromptsEnabled: true, enabled: true, usageStatsEnabled: true }),
    );
    expect(api.updateSettings).toHaveBeenCalledTimes(1);
    await screen.findByTestId("gototrack-guide-on");
    expect(screen.getByText(COPY.onTitle)).toBeTruthy();
  });

  it("Turn on > given notifications blocked > then the opt-in alone; the reminder waits for the member", async () => {
    const api = fakeApi({ enabled: false });
    renderPage({ api, detector: fakeDetector({ notifications: false, usageAccess: true }) });

    fireEvent.click(await screen.findByRole("button", { name: COPY.turnOn }));

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ enabled: true, usageStatsEnabled: true }));
  });

  it("Turn on > given no Usage Access > then the allow sheet, Android settings, and the opt-in only once the member comes back with it on", async () => {
    const phone = { notifications: true, usageAccess: false };
    const detector = fakeDetector(phone);
    const api = fakeApi({ enabled: false });
    renderPage({ api, detector });

    fireEvent.click(await screen.findByRole("button", { name: COPY.turnOn }));

    await screen.findByText(COPY.allowTitle);
    expect(screen.getByText(COPY.allowBody)).toBeTruthy();
    expect(screen.getByText(COPY.allowSwitch)).toBeTruthy();
    expect(api.updateSettings).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: COPY.allowButton }));
    await waitFor(() => expect(detector.openUsageAccessSettings).toHaveBeenCalledOnce());

    phone.usageAccess = true;
    await comeBack();

    await waitFor(() =>
      expect(api.updateSettings).toHaveBeenCalledWith({ backgroundPromptsEnabled: true, enabled: true, usageStatsEnabled: true }),
    );
    await screen.findByTestId("gototrack-guide-on");
    expect(screen.queryByText(COPY.allowTitle)).toBeNull();
  });

  it("Turn on > given the member comes back without allowing it > then the sheet stays with the denied words, and nothing is written", async () => {
    const detector = fakeDetector({ notifications: true, usageAccess: false });
    const api = fakeApi({ enabled: false });
    renderPage({ api, detector });

    fireEvent.click(await screen.findByRole("button", { name: COPY.turnOn }));
    fireEvent.click(await screen.findByRole("button", { name: COPY.allowButton }));
    await comeBack();

    await screen.findByText(COPY.allowDenied);
    expect(screen.getByText(COPY.allowTitle)).toBeTruthy();
    expect(api.updateSettings).not.toHaveBeenCalled();
  });

  it("Turn on > given the sheet closed before Android settings > then no denied words and no write on return", async () => {
    const phone = { notifications: true, usageAccess: false };
    const api = fakeApi({ enabled: false });
    renderPage({ api, detector: fakeDetector(phone) });

    fireEvent.click(await screen.findByRole("button", { name: COPY.turnOn }));
    await screen.findByText(COPY.allowTitle);
    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    phone.usageAccess = true;
    await comeBack();

    expect(api.updateSettings).not.toHaveBeenCalled();
    expect(screen.queryByText(COPY.allowDenied)).toBeNull();
  });
});

describe("GoGoTrack page · On", () => {
  it("given opted in with Usage Access > then the On board: status, reminder, shops, Turn off", async () => {
    renderPage({
      api: fakeApi({ background_prompts_enabled: true, enabled: true }),
      detector: fakeDetector({ notifications: true, usageAccess: true }),
    });

    await screen.findByTestId("gototrack-guide-on");
    await screen.findByText("We remind you when you open one of 4 supported shopping apps.");
    expect(screen.getByText(COPY.remind)).toBeTruthy();
    expect(screen.getByText(COPY.remindSub)).toBeTruthy();
    expect(screen.getByText(COPY.shops)).toBeTruthy();
    expect(screen.getByRole("button", { name: COPY.turnOff })).toBeTruthy();
    expect(screen.queryByRole("button", { name: COPY.turnOn })).toBeNull();
    await waitFor(() => expect(screen.getByRole("switch", { name: COPY.remind }).getAttribute("aria-checked")).toBe("true"));
  });

  it("reminder > given the preference on but notifications blocked on the phone > then the switch shows off (the real state)", async () => {
    renderPage({
      api: fakeApi({ background_prompts_enabled: true, enabled: true }),
      detector: fakeDetector({ notifications: false, usageAccess: true }),
    });

    await screen.findByTestId("gototrack-guide-on");
    await waitFor(() => expect(screen.getByRole("switch", { name: COPY.remind }).getAttribute("aria-checked")).toBe("false"));
  });

  it("reminder > given notifications blocked > then turning it on asks the phone, and saves once the member allows it", async () => {
    const phone = { notifications: false, usageAccess: true };
    const detector = fakeDetector(phone);
    const api = fakeApi({ background_prompts_enabled: false, enabled: true });
    renderPage({ api, detector });

    fireEvent.click(await screen.findByRole("switch", { name: COPY.remind }));
    await waitFor(() => expect(detector.requestNotificationPermission).toHaveBeenCalledOnce());
    expect(api.updateSettings).not.toHaveBeenCalled();

    phone.notifications = true;
    await comeBack();

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ backgroundPromptsEnabled: true, enabled: true }));
    await waitFor(() => expect(screen.getByRole("switch", { name: COPY.remind }).getAttribute("aria-checked")).toBe("true"));
  });

  it("reminder > given the member came back without allowing notifications > then a later return does not turn it on by itself", async () => {
    const phone = { notifications: false, usageAccess: true };
    const api = fakeApi({ background_prompts_enabled: false, enabled: true });
    renderPage({ api, detector: fakeDetector(phone) });

    fireEvent.click(await screen.findByRole("switch", { name: COPY.remind }));
    await comeBack();
    expect(api.updateSettings).not.toHaveBeenCalled();

    // Later the member allows notifications for some other reason and returns.
    phone.notifications = true;
    await comeBack();

    expect(api.updateSettings).not.toHaveBeenCalled();
  });

  it("reminder > given it is on > then turning it off saves the preference off", async () => {
    const api = fakeApi({ background_prompts_enabled: true, enabled: true });
    renderPage({ api, detector: fakeDetector({ notifications: true, usageAccess: true }) });

    const reminder = await screen.findByRole("switch", { name: COPY.remind });
    await waitFor(() => expect(reminder.getAttribute("aria-checked")).toBe("true"));
    fireEvent.click(reminder);

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ backgroundPromptsEnabled: false }));
  });

  it("Turn off > then clears the opt-in and the reminder in one write, stops the monitor, and fires gototrack_disabled", async () => {
    const disabled = vi.spyOn(telemetry, "trackGoGoTrackDisabled");
    const detector = fakeDetector({ notifications: true, usageAccess: true });
    const api = fakeApi({ background_prompts_enabled: true, enabled: true });
    renderPage({ api, detector });

    fireEvent.click(await screen.findByRole("button", { name: COPY.turnOff }));

    await waitFor(() => expect(api.updateSettings).toHaveBeenCalledWith({ backgroundPromptsEnabled: false, enabled: false }));
    expect(detector.stopDetection).toHaveBeenCalled();
    expect(disabled).toHaveBeenCalledWith({ disableReason: "settings_toggle" });
    await screen.findByTestId("gototrack-guide-off");
  });

  it("Recently activated > given GoGoTrack activations in the timeline > then named rows with Activated", async () => {
    const now = Date.parse("2026-10-23T07:00:00.000Z");
    const timeline = {
      activations: [
        { _id: "a-1", createdAt: "2026-10-23T05:01:00.000Z", detection_event_id: "d-1", merchant_id: "m-shopee", source: "gototrack" },
        { _id: "a-2", createdAt: "2026-10-22T02:10:00.000Z", merchant_id: "m-lazada", source: "gototrack_background_prompt" },
      ],
      detections: [{ _id: "d-1", matched: true, merchant_name: "Shopee" }],
    };
    renderPage({
      api: fakeApi({ enabled: true }, timeline),
      detector: fakeDetector({ notifications: true, usageAccess: true }),
      now: () => now,
    });

    await screen.findByText(COPY.recent);
    expect(screen.getByText("Today, 12:01")).toBeTruthy();
    expect(screen.getByText("Yesterday, 09:10")).toBeTruthy();
    expect(screen.getAllByText(COPY.activated)).toHaveLength(2);
  });
});

describe("GoGoTrack page · honest states", () => {
  it("loading > given the settings have not answered > then a quiet loading state: no Turn on, no alert", async () => {
    const api = { ...fakeApi({}), getSettings: vi.fn(() => new Promise<unknown>(() => undefined)) };
    renderPage({ api, detector: fakeDetector({ notifications: true, usageAccess: false }) });

    await screen.findByTestId("gototrack-guide-loading");
    expect(screen.queryByRole("button", { name: COPY.turnOn })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("error > given the settings fail to load > then a retry, never the defaults shown as Off; the retry loads the page", async () => {
    const api = fakeApi({ enabled: true });
    api.getSettings.mockRejectedValueOnce(new ApiError("Forbidden", 403));
    renderPage({ api, detector: fakeDetector({ notifications: true, usageAccess: true }) });

    await screen.findByText(COPY.loadFailed);
    expect(screen.queryByRole("button", { name: COPY.turnOn })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: COPY.retry }));

    await screen.findByTestId("gototrack-guide-on");
  });

  it("loading > given the native Usage Access check fails > then Off, never stuck loading", async () => {
    const detector = {
      ...fakeDetector({ notifications: true, usageAccess: false }),
      hasUsageAccessPermission: vi.fn(async () => {
        throw new Error("React context is unavailable");
      }),
    };
    renderPage({ api: fakeApi({ enabled: true }), detector });

    await screen.findByTestId("gototrack-guide-off");
    expect(screen.getByRole("button", { name: COPY.turnOn })).toBeTruthy();
  });

  it("kill switch > given the server reports GoGoTrack paused > then the paused note and GoGoLink, never Turn on", async () => {
    renderPage({ api: fakeApi({ enabled: false, feature_enabled: false }), detector: fakeDetector({ notifications: true, usageAccess: true }) });

    await screen.findByText(COPY.pausedTitle);
    expect(screen.getByText(COPY.pausedBody)).toBeTruthy();
    expect(screen.getByRole("button", { name: COPY.goLink })).toBeTruthy();
    expect(screen.queryByRole("button", { name: COPY.turnOn })).toBeNull();
  });

  it("route guard > given the market hides GoGoTrack > then the page does not render (it redirects to Profile)", () => {
    chrome.gototrack = "hidden";
    renderPage({ api: fakeApi({ enabled: true }), detector: fakeDetector({ notifications: true, usageAccess: true }) });

    expect(screen.queryByTestId("gototrack-guide-screen")).toBeNull();
  });

  it("route guard > given the build hides GoGoTrack > then the page does not render", () => {
    renderPage({ api: fakeApi({ enabled: true }), capabilityOverride: "hidden", detector: fakeDetector({ notifications: true, usageAccess: true }) });

    expect(screen.queryByTestId("gototrack-guide-screen")).toBeNull();
  });
});

describe("GoGoTrack page · store build (catalog)", () => {
  it("given catalog mode > then the coming-soon note, every enabled shop, search, and GoGoLink", async () => {
    renderPage({ api: fakeApi({ enabled: false }), capabilityOverride: "catalog", detector: fakeDetector({ notifications: true, usageAccess: true }) });

    expect(screen.getByText(COPY.soonTitle)).toBeTruthy();
    expect(screen.getByText(COPY.soonBody)).toBeTruthy();
    await screen.findByText("Supported shops (5)");
    expect(screen.getByText("Gother")).toBeTruthy();
    expect(screen.getByText("Up to 18.13%")).toBeTruthy();
    expect(screen.getByRole("button", { name: COPY.goLink })).toBeTruthy();
    expect(screen.queryByRole("button", { name: COPY.turnOn })).toBeNull();

    fireEvent.change(screen.getByLabelText(COPY.search), { target: { value: "laz" } });
    expect(screen.getByText("Lazada")).toBeTruthy();
    expect(screen.queryByText("Shopee")).toBeNull();

    fireEvent.change(screen.getByLabelText(COPY.search), { target: { value: "zzz" } });
    expect(screen.getByText(COPY.noMatch)).toBeTruthy();
  });

  it("given a phone without the native detector (web, other builds) > then the catalog board, never a Turn on that cannot work", async () => {
    renderPage({
      api: fakeApi({ enabled: false }),
      detector: { ...fakeDetector({ notifications: true, usageAccess: false }), isAndroidSupported: () => false },
    });

    expect(screen.getByText(COPY.soonTitle)).toBeTruthy();
    expect(screen.queryByRole("button", { name: COPY.turnOn })).toBeNull();
  });

  it("given merchants with logo_url > then catalog shop rows render brand logos and fall back to first letter when absent", async () => {
    const api = {
      ...fakeApi({ enabled: false }),
      getMerchants: vi.fn(async () => [
        {
          merchant_id: "offer-involve-3579",
          merchant_name: "AliExpress",
          android_packages: [],
          cashback_rate: "4.4%",
          logo_url: "https://media.gogocash.co/brands/aliexpress/logo.webp",
        },
        {
          merchant_id: "offer-involve-4942",
          merchant_name: "Gother",
          android_packages: [],
          cashback_rate: "4%",
        },
      ]),
    } satisfies GoGoTrackGuideApi;

    renderPage({
      api,
      capabilityOverride: "catalog",
      detector: fakeDetector({ notifications: true, usageAccess: false }),
    });

    await screen.findByText("Supported shops (2)");
    expect(screen.getByLabelText("AliExpress logo")).toBeTruthy();
    expect(screen.queryByLabelText("Gother logo")).toBeNull();
    expect(screen.getByText("G")).toBeTruthy();
  });
});

/*
 * Haptics (#6058 task 6): Turn on, Open Android settings and Try again are kit
 * primary buttons, so each tap plays the kit's one press. The page used to add
 * a `primaryPress` of its own to each, which made two haptics for one tap; it
 * plays none now. Turn off and the reminder switch still play their own.
 */
describe("GoGoTrack page · haptics", () => {
  beforeEach(() => moment.mockClear());

  it("Turn on > one press for the tap, and nothing more from the page", async () => {
    renderPage({ api: fakeApi({ enabled: false }), detector: fakeDetector({ notifications: true, usageAccess: true }) });

    fireEvent.click(await screen.findByRole("button", { name: COPY.turnOn }));
    await screen.findByTestId("gototrack-guide-on");

    expect(moment.mock.calls).toEqual([["press"]]);
  });

  it("Open Android settings > one press for the tap", async () => {
    const detector = fakeDetector({ notifications: true, usageAccess: false });
    renderPage({ api: fakeApi({ enabled: false }), detector });
    fireEvent.click(await screen.findByRole("button", { name: COPY.turnOn }));
    await screen.findByText(COPY.allowTitle);
    moment.mockClear();

    fireEvent.click(screen.getByRole("button", { name: COPY.allowButton }));
    await waitFor(() => expect(detector.openUsageAccessSettings).toHaveBeenCalledOnce());

    expect(moment.mock.calls).toEqual([["press"]]);
  });

  it("Try again > one press for the tap", async () => {
    const api = fakeApi({ enabled: true });
    api.getSettings.mockRejectedValueOnce(new ApiError("Forbidden", 403));
    renderPage({ api, detector: fakeDetector({ notifications: true, usageAccess: true }) });
    await screen.findByText(COPY.loadFailed);

    fireEvent.click(screen.getByRole("button", { name: COPY.retry }));
    await screen.findByTestId("gototrack-guide-on");

    expect(moment.mock.calls).toEqual([["press"]]);
  });
});

describe("GoGoTrack page · words", () => {
  it("source > then no developer wording reaches members", () => {
    const testDir = dirname(fileURLToPath(import.meta.url));
    const source = ["GoGoTrackGuide.tsx", "GoGoTrackGuideScreen.tsx", "gototrackGuideCopy.ts"]
      .map((file) => readFileSync(resolve(testDir, "../screens/guide/gototrack", file), "utf8"))
      .join("\n");
    for (const words of ["Play build", "native detector", "Android packages", "PII", "Screenshot recovery", "merchantId"]) {
      expect(source).not.toContain(words);
    }
  });
});
