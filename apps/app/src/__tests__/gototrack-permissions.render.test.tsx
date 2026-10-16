import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement, type ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";

// CustomerGoGoTrackScreen reaches i18n/LocaleProvider -> expo-localization ->
// expo-modules-core (native `expo` global absent under happy-dom). Device locale
// is not under test; mock the module at the seam (same as customer-gototrack.render).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

import type { GoGoTrackDetector } from "@mobile/gototrack/detector";
import { ToastProvider } from "@mobile/components/Toast";
import { SYSTEM_CONSENT_GOTOTRACK_COPY } from "@mobile/consent/systemConsentCopy";
import { translateCopy } from "@mobile/i18n/messages";
import { GoGoTrackUsageAccessBanner } from "@mobile/gototrack/GoGoTrackUsageAccessBanner";
import { CustomerGoGoTrackScreen } from "@mobile/screens/CustomerGoGoTrackScreen";

function renderGoGoTrackScreen(props: ComponentProps<typeof CustomerGoGoTrackScreen>) {
  return render(createElement(ToastProvider, {}, createElement(CustomerGoGoTrackScreen, props)));
}

function spyDetector(overrides: Partial<GoGoTrackDetector> = {}): GoGoTrackDetector {
  return {
    isAndroidSupported: () => true,
    hasUsageAccessPermission: vi.fn(async () => false),
    openUsageAccessSettings: vi.fn(async () => undefined),
    hasNotificationListenerPermission: vi.fn(async () => false),
    openNotificationListenerSettings: vi.fn(async () => undefined),
    getCurrentForegroundPackage: vi.fn(async () => null),
    startDetection: vi.fn(async () => undefined),
    stopDetection: vi.fn(async () => undefined),
    ...overrides,
  };
}

const PRIMER = SYSTEM_CONSENT_GOTOTRACK_COPY;

// Task 7 brief: exact English key. Coverage expectation for non-TH users.
const COVERAGE_LINE =
  "GoGoTrack currently works with Thai stores, including Shopee Thailand. Stores from other countries are not tracked yet.";

function expectPrimerChecklist(order: HTMLElement) {
  expect(screen.getByText(PRIMER.primerBody)).toBeTruthy();
  for (const step of [PRIMER.step1, PRIMER.step2, PRIMER.step3]) {
    expect(screen.getByText(step)).toBeTruthy();
  }
  // Privacy line + all three steps sit before the settings button.
  for (const text of [PRIMER.primerBody, PRIMER.step1, PRIMER.step2, PRIMER.step3]) {
    const node = screen.getByText(text);
    expect(
      node.compareDocumentPosition(order) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  }
}

function expectNoPrimerChecklist() {
  for (const text of [
    PRIMER.primerTitle,
    PRIMER.primerBody,
    PRIMER.step1,
    PRIMER.step2,
    PRIMER.step3,
  ]) {
    expect(screen.queryByText(text)).toBeNull();
  }
}

describe("GoGoTrack Usage Access primer checklist (render)", () => {
  it("permissions page + ungranted > shows title, privacy line and 3 steps before the settings button", async () => {
    await act(async () => {
      renderGoGoTrackScreen({ mode: "permissions", detector: spyDetector() });
    });

    expect(screen.getByText(PRIMER.primerTitle)).toBeTruthy();
    expectPrimerChecklist(screen.getByText("Open Usage Access settings"));
  });

  it("permissions page + granted > renders no primer checklist", async () => {
    await act(async () => {
      renderGoGoTrackScreen({
        mode: "permissions",
        detector: spyDetector({ hasUsageAccessPermission: vi.fn(async () => true) }),
      });
    });

    expectNoPrimerChecklist();
  });

  it("permissions page + unsupported (iOS/web) > renders no primer checklist", async () => {
    await act(async () => {
      renderGoGoTrackScreen({ mode: "permissions" });
    });

    expectNoPrimerChecklist();
  });

  it("hub banner + ungranted > renders the same primer copy and steps before the button", async () => {
    await act(async () => {
      render(createElement(GoGoTrackUsageAccessBanner, { detector: spyDetector() }));
    });

    expectPrimerChecklist(screen.getByTestId("gototrack-usage-access-settings-button"));
  });

  it("hub banner + granted > renders nothing", async () => {
    await act(async () => {
      render(
        createElement(GoGoTrackUsageAccessBanner, {
          detector: spyDetector({ hasUsageAccessPermission: vi.fn(async () => true) }),
        }),
      );
    });

    expect(screen.queryByTestId("gototrack-usage-access-banner")).toBeNull();
    expectNoPrimerChecklist();
  });
});

describe("GoGoTrack permissions screen (render)", () => {
  it("permissions mode > renders disclosure title + grant hero + Open Usage Access settings", async () => {
    const detector = spyDetector();

    await act(async () => {
      renderGoGoTrackScreen({ mode: "permissions", detector });
    });

    expect(screen.getByText("Usage access disclosure")).toBeTruthy();
    expect(screen.getByText("Enable all GoGoTrack permissions")).toBeTruthy();
    expect(screen.getByText("Open Usage Access settings")).toBeTruthy();
  });

  it("permissions mode > states Thai-store coverage inside the disclosure card, as its own line", async () => {
    await act(async () => {
      renderGoGoTrackScreen({ mode: "permissions" });
    });

    const coverage = screen.getByText(COVERAGE_LINE);
    const title = screen.getByText("Usage access disclosure");
    // Same card as the disclosure title (shared parent), not a separate surface.
    expect(coverage.parentElement).toBe(title.parentElement);
    // Its own element: not merged into the Usage Access disclosure body.
    const body = screen.getByText(/^These controls map to native OS permission prompts/);
    expect(body).not.toBe(coverage);
    expect(body.textContent).not.toContain("Thai stores");
  });

  it("coverage line > speaks only about stores, never about detection platforms", () => {
    expect(COVERAGE_LINE).not.toMatch(/\b(iOS|iPhone|Android|detect|usage)/i);
  });

  it("coverage line > resolves to reviewed Thai and Vietnamese, not English fallback", () => {
    expect(translateCopy(COVERAGE_LINE, "th")).not.toBe(COVERAGE_LINE);
    expect(translateCopy(COVERAGE_LINE, "vi")).not.toBe(COVERAGE_LINE);
  });

  it("android + ungranted > shows a grant control that opens usage-access settings", async () => {
    const detector = spyDetector();

    await act(async () => {
      renderGoGoTrackScreen({ mode: "permissions", detector });
    });

    const button = screen.getByText("Open Usage Access settings");
    await act(async () => {
      fireEvent.click(button);
    });

    expect(detector.openUsageAccessSettings).toHaveBeenCalledOnce();
  });

  it("default (unsupported, iOS/web) > shows no grant control", async () => {
    await act(async () => {
      renderGoGoTrackScreen({ mode: "permissions" });
    });

    expect(screen.queryByText("Open Usage Access settings")).toBeNull();
  });

  it("permissions mode > does not surface notification-listener grant copy", async () => {
    await act(async () => {
      renderGoGoTrackScreen({ mode: "permissions" });
    });

    expect(screen.queryByText("Notification listener matching")).toBeNull();
    expect(screen.queryByText("Notification listener")).toBeNull();
  });
});

// A settings row renders as [Switch, [rowTitle, rowBody]] — walk from the title
// back up to the row so the switch and its label are queried together.
function settingRowFor(title: string) {
  const label = screen.getByText(title);
  const row = label.parentElement?.parentElement;
  if (!row) {
    throw new Error(`No setting row found for "${title}"`);
  }
  return row as HTMLElement;
}

function cashbackNotificationsCard() {
  const title = screen.getByText("Cashback notifications");
  return title.parentElement?.parentElement as HTMLElement;
}

describe("GoGoTrack hub overview (render)", () => {
  it("hub mode > renders grant section without timeline empty-state copy", async () => {
    const detector = spyDetector();

    await act(async () => {
      renderGoGoTrackScreen({ mode: "hub", detector });
    });

    expect(screen.getByText("Enable all GoGoTrack permissions")).toBeTruthy();
    expect(screen.getByText("Tracking permissions")).toBeTruthy();
    expect(
      screen.queryByText(
        "Sign in and open a supported store to see live sessions here.",
      ),
    ).toBeNull();
  });

  it("web preview without usage access > allows toggling cashback notifications preference", async () => {
    await act(async () => {
      renderGoGoTrackScreen({ mode: "hub" });
    });

    expect(
      screen.getByText(
        "Turn permissions on or off below. Preferences save to your account; native cashback alerts need the Android app with Usage Access granted.",
      ),
    ).toBeTruthy();

    const toggle = screen.getByLabelText("Cashback notifications");
    expect(toggle.getAttribute("aria-disabled")).not.toBe("true");
    expect(
      screen.queryByText("Grant Usage Access first to enable cashback notifications."),
    ).toBeNull();
    expect(within(cashbackNotificationsCard()).getByText("Off")).toBeTruthy();

    await act(async () => {
      fireEvent.click(toggle);
    });

    expect(within(cashbackNotificationsCard()).getByText("On")).toBeTruthy();
  });

  it("android without usage access > toggle-on opens usage access settings without saving preference", async () => {
    const detector = spyDetector();

    await act(async () => {
      renderGoGoTrackScreen({ mode: "hub", detector });
    });

    const toggle = screen.getByLabelText("Cashback notifications");
    expect(toggle.getAttribute("aria-disabled")).not.toBe("true");

    await act(async () => {
      fireEvent.click(toggle);
    });

    expect(detector.openUsageAccessSettings).toHaveBeenCalledOnce();
    expect(within(cashbackNotificationsCard()).getByText("Off")).toBeTruthy();
  });

  it("web preview > enable all hero enables cashback notification preference", async () => {
    await act(async () => {
      renderGoGoTrackScreen({ mode: "hub" });
    });

    expect(within(cashbackNotificationsCard()).getByText("Off")).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByText("Enable all GoGoTrack permissions"));
    });

    expect(within(cashbackNotificationsCard()).getByText("On")).toBeTruthy();
  });
});

describe("GoGoTrack settings screen (render)", () => {
  it("settings mode > does not surface the deferred notification-listener control", async () => {
    await act(async () => {
      renderGoGoTrackScreen({ mode: "settings" });
    });

    expect(screen.queryByText("Notification listener matching")).toBeNull();
    expect(
      screen.queryByText(
        "Not available in this preview yet. Shopee detection uses Usage Access and cashback notifications only.",
      ),
    ).toBeNull();
    expect(screen.getByText("Usage access detection")).toBeTruthy();
    expect(screen.getByText("PII minimization")).toBeTruthy();
  });

  it("settings mode > off Android the Usage Access toggle writes instead of being swallowed", async () => {
    // Regression guard for the dead-switch bug: handleSettingChange used to run
    // the Android Usage Access gate on every platform. Off Android the detector
    // reports the grant as permanently denied and openUsageAccessSettings is a
    // no-op, so the handler returned before setField and the switch snapped back
    // with no toast. This render harness aliases react-native -> react-native-web,
    // so Platform.OS is "web" here — the exact case that used to be swallowed.
    const detector = spyDetector();

    await act(async () => {
      renderGoGoTrackScreen({ mode: "settings", detector });
    });

    const row = settingRowFor("Usage access detection");
    const toggle = within(row).getByRole("switch");
    expect(toggle).toHaveProperty("checked", false);

    await act(async () => {
      fireEvent.click(toggle);
    });

    expect(detector.openUsageAccessSettings).not.toHaveBeenCalled();
    expect(within(row).getByRole("switch")).toHaveProperty("checked", true);
  });
});
