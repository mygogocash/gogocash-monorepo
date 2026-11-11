import { createElement } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/*
 * The add tab's app select is seeded with the first app and can never be
 * emptied, which is why its frame is always the chosen green — see
 * spend-add-tab-marks.test.ts, "the select bar tells the truth about itself".
 * That guard used to pin the seed as call-site text,
 * `useState(SPEND_IMPORT_APPS[0].id)`, so a rename or a lazy initialiser would
 * break it while the select still started on the first app. This mounts the
 * tab and asks the select what it says it holds (#2666).
 *
 * Mocks mirror spend-add-tab-message-tone.render.test.tsx.
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

// #6058: the moment each pick plays (pinned at the end of the file).
const playHaptic = vi.hoisted(() => vi.fn());
vi.mock("@mobile/lib/hapticMoment", () => ({ playHaptic }));

vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  return {
    ...actual,
    Redirect: () => null,
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: vi.fn(() => true),
      push: vi.fn(),
      replace: vi.fn(),
    }),
    usePathname: () => "/spend/import",
  };
});

vi.mock("@mobile/config/featureFlags", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/config/featureFlags")>();
  return { ...actual, isSpendEnabled: () => true };
});
vi.mock("@mobile/navigation/appChrome", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/navigation/appChrome")>();
  return { ...actual, useMarketSpendEnabled: () => true };
});
vi.mock("@mobile/auth/useAuthGuardSession", () => ({
  useAuthGuardSession: () => ({ isAuthed: true }),
}));

vi.mock("@mobile/spend/spendResource", () => ({
  autologCashbackPurchases: vi.fn(async () => ({ added: 0, skipped: 0 })),
  enqueueSpendImport: vi.fn(async () => ({
    job_id: "job-1",
    status: "queued",
  })),
  fetchSpendBankLinkStatus: vi.fn(async () => ({ available: false })),
  fetchSpendImportJob: vi.fn(async () => ({
    job_id: "job-1",
    status: "running",
  })),
  startSpendBankLink: vi.fn(async () => ({ connect_url: "https://x.test" })),
}));
vi.mock("@mobile/spend/spendTelemetry", () => ({
  trackSpendImportStarted: vi.fn(),
  trackSpendTxAdded: vi.fn(),
}));
vi.mock("@mobile/spend/pickSpendImportFile", () => ({
  pickSpendImportFile: vi.fn(async () => ({ ok: false as const })),
}));

import { CustomerSpendImportScreen } from "@mobile/screens/CustomerSpendImportScreen";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { SPEND_IMPORT_APPS } from "@mobile/spend/spendImportApps";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function renderImportPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(
        LocaleProvider,
        {},
        createElement(CustomerSpendImportScreen),
      ),
    ),
  );
}

describe("Add tab > the app select starts on the first app", () => {
  const [first] = SPEND_IMPORT_APPS;

  it("given a fresh mount > then the select names the first app", async () => {
    renderImportPage();

    expect(
      await screen.findByLabelText(`Choose which app: ${first.name}`),
    ).toBeTruthy();
  });
});

/*
 * #6058 task 4: the app select is a picker. Opening it is silent, choosing the
 * app already on is silent, and choosing a different one ticks `segmentChange`.
 */
describe("Add tab > the app select ticks segmentChange", () => {
  const [first, second] = SPEND_IMPORT_APPS;

  it("given the app already on, then another > then only the other ticks", async () => {
    playHaptic.mockClear();
    renderImportPage();

    fireEvent.click(await screen.findByLabelText(`Choose which app: ${first.name}`));
    expect(playHaptic).not.toHaveBeenCalled();

    // The bar names the app on show as well as the menu, so take the menu's row (the later one).
    const firstRows = screen.getAllByText(first.name);
    fireEvent.click(firstRows[firstRows.length - 1] as HTMLElement);
    expect(playHaptic).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByLabelText(`Choose which app: ${first.name}`));
    fireEvent.click(screen.getByText(second.name));
    expect(playHaptic.mock.calls).toEqual([["segmentChange"]]);
  });
});
