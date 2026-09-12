import { createElement } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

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
    usePathname: () => "/spend/all",
  };
});
vi.mock("@mobile/config/featureFlags", async () => {
  const actual = await vi.importActual<
    typeof import("@mobile/config/featureFlags")
  >("@mobile/config/featureFlags");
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
  addSpendTx: vi.fn(async () => ({ id: "tx-new" })),
  deleteSpendTx: vi.fn(async () => undefined),
  fetchSpendCategories: vi.fn(async () => [] as unknown[]),
  fetchSpendMonths: vi.fn(async () => [] as unknown[]),
  fetchSpendSummary: vi.fn(async () => null),
  fetchSpendTxs: vi.fn(async () => [] as unknown[]),
  updateSpendTx: vi.fn(async () => undefined),
}));
vi.mock("@mobile/spend/spendResource", () => spendApi);
vi.mock("@mobile/spend/spendTelemetry", () => ({ trackSpendTxAdded: vi.fn() }));

import { CustomerSpendAllScreen } from "@mobile/screens/CustomerSpendAllScreen";
import { LocaleProvider } from "@mobile/i18n/LocaleProvider";
import { ThemeProvider } from "@mobile/theme/ThemeProvider";

function renderRecordsPage() {
  return render(
    createElement(
      ThemeProvider,
      {},
      createElement(LocaleProvider, {}, createElement(CustomerSpendAllScreen)),
    ),
  );
}

beforeEach(() => {
  for (const fn of Object.values(spendApi)) fn.mockClear();
  router.push.mockClear();
});

describe("records tab > the reason lands on the control that caused it", () => {
  it("given Save with no amount > then the line sits inside the add panel, marked bad", async () => {
    renderRecordsPage();

    fireEvent.click(await screen.findByText("＋ Add expense"));
    // A Pressable that has just become enabled drops a click sent in the same
    // tick under loop contention (#2219) — let the tree settle first.
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    const line = await screen.findByText("Type an amount first.");
    expect(line.getAttribute("data-testid")).toBe("spend-message-bad");

    // Containment, not document order: the Save button and the reason must
    // share an ancestor, or the reason is somewhere the thumb is not.
    const save = screen.getByText("Save");
    const panel = save.closest('[class*="css-view"]')?.parentElement ?? null;
    expect(panel).not.toBeNull();
    expect(panel?.contains(line)).toBe(true);

    expect(spendApi.addSpendTx).not.toHaveBeenCalled();
  });

  it("given the save fails > then it does not read like the empty state", async () => {
    spendApi.addSpendTx.mockRejectedValueOnce(new Error("428"));
    renderRecordsPage();

    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    await waitFor(() => {
      expect(spendApi.addSpendTx).toHaveBeenCalledTimes(1);
    });
    const failure = await screen.findByText("Could not save that. Try again.");
    expect(failure.getAttribute("data-testid")).toBe("spend-message-bad");
  });

  it("given the save succeeds > then the confirmation is good, not an alert", async () => {
    renderRecordsPage();

    fireEvent.click(await screen.findByText("＋ Add expense"));
    const amount = await screen.findByLabelText("Amount in baht");
    fireEvent.change(amount, { target: { value: "240.50" } });
    await act(async () => {});
    fireEvent.click(await screen.findByText("Save"));

    const done = await screen.findByText("Saved.");
    expect(done.getAttribute("data-testid")).toBe("spend-message-good");
    // Success is not announced — an alert role on every saved row would talk
    // over a screen reader for the whole session.
    expect(done.getAttribute("role")).not.toBe("alert");
  });
});
