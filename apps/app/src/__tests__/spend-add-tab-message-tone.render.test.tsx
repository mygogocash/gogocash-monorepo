import { createElement } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * The Add tab used to render every status line — 8 of them failures — through
 * a single `<Text>` with no tone and no alert role at all. Records
 * (`CustomerSpendAllScreen`) and Overview (`CustomerSpendScreen`) both already
 * announce their failures; this is the same fix on the tab that owns the
 * feature's two longest-running actions (file upload, cashback autolog).
 *
 * Mirrors `spend-records-message-tone.render.test.tsx`: a failure gets
 * `accessibilityRole="alert"` (renders as `role="alert"` on web) and the
 * `spend-message-bad` testID; a success — and the deliberately-not-a-failure
 * "no new purchases" line — gets neither.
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
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function renderImportPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendImportScreen)),
    ),
  );
}

beforeEach(() => {
  for (const fn of Object.values(spendApi)) fn.mockClear();
  picker.pickSpendImportFile.mockClear();
  router.push.mockClear();
});

describe("Add tab > a failure is announced, a non-failure is not", () => {
  it("given the cashback pull fails > then the line is an alert marked bad", async () => {
    spendApi.autologCashbackPurchases.mockRejectedValueOnce(new Error("500"));
    renderImportPage();

    fireEvent.click(await screen.findByText("Add my GoGoCash purchases"));
    await act(async () => {});

    const line = await screen.findByText(
      "Could not add cashback purchases. Try again.",
    );
    expect(line.getAttribute("role")).toBe("alert");
    expect(line.getAttribute("data-testid")).toBe("spend-message-bad");
  });

  it("given the cashback pull adds purchases > then the confirmation is good, not an alert", async () => {
    spendApi.autologCashbackPurchases.mockResolvedValueOnce({
      added: 3,
      skipped: 1,
    });
    renderImportPage();

    fireEvent.click(await screen.findByText("Add my GoGoCash purchases"));
    await act(async () => {});

    const line = await screen.findByText(
      "Added purchases from your cashback history.",
    );
    expect(line.getAttribute("role")).not.toBe("alert");
    expect(line.getAttribute("data-testid")).toBe("spend-message-good");
  });

  it("given the cashback pull finds nothing new > then it is informational, not an alert", async () => {
    // The deliberate call: "no new purchases" is not a failure, so it must
    // not talk over the user the way an alert role would.
    spendApi.autologCashbackPurchases.mockResolvedValueOnce({
      added: 0,
      skipped: 0,
    });
    renderImportPage();

    fireEvent.click(await screen.findByText("Add my GoGoCash purchases"));
    await act(async () => {});

    const line = await screen.findByText("No new cashback purchases to add.");
    expect(line.getAttribute("role")).not.toBe("alert");
    expect(line.getAttribute("data-testid")).toBe("spend-message-good");
  });

  it("given a file starts uploading > then the queued line is good, not an alert", async () => {
    renderImportPage();

    fireEvent.click(await screen.findByText("Upload your file"));
    await act(async () => {});

    const line = await screen.findByText(
      "Import queued. Stay on this page while we read it.",
    );
    expect(line.getAttribute("role")).not.toBe("alert");
    expect(line.getAttribute("data-testid")).toBe("spend-message-good");
  });

  it("given the enqueue call fails outright > then the line is an alert marked bad", async () => {
    spendApi.enqueueSpendImport.mockRejectedValueOnce(new Error("500"));
    renderImportPage();

    fireEvent.click(await screen.findByText("Upload your file"));
    await act(async () => {});

    const line = await screen.findByText(
      "Could not start the import. Try the file again.",
    );
    expect(line.getAttribute("role")).toBe("alert");
    expect(line.getAttribute("data-testid")).toBe("spend-message-bad");
  });
});
