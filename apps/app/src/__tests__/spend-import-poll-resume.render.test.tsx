import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The import poll used to strand its job.
 *
 * `CustomerSpendImportScreen` polls `/spend/imports/{id}` every 1.5s for 20
 * ticks. Three of the four exits from that loop cleared `jobId`; the timeout
 * did not — it cleared the interval, said "still running", and left the id
 * sitting in the state the effect is keyed on. Two faults, both pinned here:
 *
 *   · the member is told the import is still going and given nothing to do
 *     about it, on a screen that will never update again by itself
 *   · `tc` is memoised on the locale, so switching language after the timeout
 *     re-runs the effect against the stale id and re-arms a whole 30-second
 *     poll for work that finished long ago
 */
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

const router = vi.hoisted(() => ({
  back: vi.fn(),
  canGoBack: vi.fn(() => true),
  push: vi.fn(),
  replace: vi.fn(),
}));
vi.mock("expo-router", async (importOriginal) => {
  const actual = await importOriginal<typeof import("expo-router")>();
  return {
    ...actual,
    Redirect: () => null,
    useRouter: () => router,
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

const spendApi = vi.hoisted(() => ({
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
vi.mock("@mobile/spend/spendResource", () => spendApi);
vi.mock("@mobile/spend/spendTelemetry", () => ({
  trackSpendImportStarted: vi.fn(),
  trackSpendTxAdded: vi.fn(),
}));

const picker = vi.hoisted(() => ({
  pickSpendImportFile: vi.fn(async () => ({
    ok: true as const,
    blob: new Blob(["a,b\n1,2\n"]),
    filename: "export.csv",
  })),
}));
vi.mock("@mobile/spend/pickSpendImportFile", () => picker);

import { CustomerSpendImportScreen } from "@mobile/screens/CustomerSpendImportScreen";
import { SPEND_IMPORT_STILL_RUNNING } from "@mobile/spend/spendImportCopy";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";
import { translateCopy } from "@mobile/i18n/messages";

/**
 * The poll's own two numbers, mirrored here (not imported: the screen does
 * not export them) so a tick-boundary test can name exactly what it means.
 */
const POLL_TICK_MS = 1500;
const POLL_TICKS = 20;

/** 20 ticks at 1.5s — the whole fast poll, in one advance. */
const WHOLE_POLL_MS = POLL_TICKS * POLL_TICK_MS;

function renderImportPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendImportScreen)),
    ),
  );
}

/** Start an import and run the fast poll out with the job still running. */
async function importUntilTimeout() {
  renderImportPage();
  fireEvent.click(await screen.findByText("Upload your file"));
  // A Pressable that has just become enabled drops a click sent in the same
  // tick under loop contention (#2219) — let the tree settle first.
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(WHOLE_POLL_MS);
  });
}

beforeEach(() => {
  // `shouldAdvanceTime` (not a bare `vi.useFakeTimers()`): `findByText`/`waitFor`
  // poll internally on a real interval, which a fully-frozen fake clock never
  // fires, so `await screen.findByText(...)` hangs to the suite's real 30s
  // timeout even though the text is already on the page. Same fix already used
  // in `customer-shop-detail.render.test.tsx`. happy-dom has no real clock of
  // its own either way, so this proves the effect's *tick count and cleanup*,
  // not wall-clock timing.
  vi.useFakeTimers({ shouldAdvanceTime: true });
  spendApi.fetchSpendImportJob.mockResolvedValue({
    job_id: "job-1",
    status: "running",
  });
  spendApi.enqueueSpendImport.mockResolvedValue({
    job_id: "job-1",
    status: "queued",
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe("GoGoSpend import > the poll's timeout is not a dead end", () => {
  it("given the fast poll runs out > then it offers a way to ask again", async () => {
    await importUntilTimeout();

    expect(screen.getByText(SPEND_IMPORT_STILL_RUNNING)).toBeTruthy();
    // The message is a statement; this is the thing to do about it.
    expect(screen.getByText("Check again")).toBeTruthy();
  });

  it("given the member asks again > then a finished job is reported", async () => {
    await importUntilTimeout();

    spendApi.fetchSpendImportJob.mockResolvedValue({
      job_id: "job-1",
      status: "succeeded",
    });
    fireEvent.click(screen.getByText("Check again"));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });

    expect(
      screen.getByText("Import finished. Your numbers are up to date."),
    ).toBeTruthy();
  });

  it("given the poll timed out > then it does not keep polling on its own", async () => {
    await importUntilTimeout();

    const afterTimeout = spendApi.fetchSpendImportJob.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WHOLE_POLL_MS);
    });

    // The id is handed to the resume control, not left in the state the effect
    // is keyed on — nothing re-arms the loop behind the member's back.
    expect(spendApi.fetchSpendImportJob.mock.calls.length).toBe(afterTimeout);
  });

  it.each(["th", "vi"] as const)(
    "given locale %s > then the resume control is translated",
    (locale) => {
      expect(translateCopy("Check again", locale)).not.toBe("Check again");
    },
  );

  it("given 19 of the 20 ticks > then the resume control has not appeared yet", async () => {
    renderImportPage();
    fireEvent.click(await screen.findByText("Upload your file"));
    await act(async () => {});
    await act(async () => {
      await vi.advanceTimersByTimeAsync((POLL_TICKS - 1) * POLL_TICK_MS);
    });

    expect(screen.queryByText(SPEND_IMPORT_STILL_RUNNING)).toBeNull();
    expect(screen.queryByText("Check again")).toBeNull();

    // The 20th tick, and only the 20th, is what surfaces it.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_TICK_MS);
    });
    expect(screen.getByText("Check again")).toBeTruthy();
  });

  it("given a fresh import starts after a timeout > then the stale resume control cannot redirect it", async () => {
    await importUntilTimeout();
    // job-1 timed out: stalledJobId now points at it, and "Check again" is
    // the only thing on screen that can act on that id.

    spendApi.enqueueSpendImport.mockResolvedValueOnce({
      job_id: "job-2",
      status: "queued",
    });
    fireEvent.click(screen.getByText("Upload your file"));
    await act(async () => {});

    // job-2 is now the live poll target. A control that still offered to
    // recheck job-1 would, if tapped, hand job-1's id back to `setJobId` and
    // silently steal the effect away from the import that is actually
    // running — orphaning job-2 with nothing left polling it. The control
    // must not survive to do that.
    expect(screen.queryByText("Check again")).toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(POLL_TICK_MS);
    });
    // And the poll that IS running is job-2's, not a resurrected job-1.
    expect(spendApi.fetchSpendImportJob).toHaveBeenLastCalledWith("job-2");
  });
});
