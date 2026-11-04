// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #5211 review L3: the classic Conversions page's "Sync now" box calls
 * PATCH /admin/update-conversion/:id, which answers 403 while the partner
 * re-read switch is off. The admin must see why, in the server's words, as
 * the per-row "Re-sync" button already shows them. Before, the catch
 * only logged in development, so a refusal showed nothing at all.
 *
 * #5211 (founder decision, 4 Nov 2026): the same route is limited to the
 * admin's own markets, so a country team asking for a conversion outside
 * them, one with no market, or an ID not stored yet gets a 403 too. Both
 * buttons show its words, with no Try again: asking again cannot change it.
 */

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getConversion: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  patch: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  searchParams: new URLSearchParams(),
  countrySet: "all" as "all" | string[],
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getConversion: mocks.getConversion,
    clearError: mocks.clearError,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: mocks.countrySet,
    canMutateGlobal: mocks.countrySet === "all",
    isHq: mocks.countrySet === "all",
  }),
}));

vi.mock("@/lib/axios/client", () => ({
  default: { patch: mocks.patch },
}));

vi.mock("react-hot-toast", () => ({
  default: { error: mocks.toastError, success: mocks.toastSuccess },
}));

import ConversionTable from "./ConversionTable";

const SWITCH_OFF =
  "Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).";
const OUT_OF_MARKETS = "This record is outside your assigned markets.";

/**
 * A row as the list sends it to a Thailand admin: no market on record (the
 * list reads a missing market as Thailand), which the server keeps for head
 * office.
 */
const NO_MARKET_ROW = {
  conversion_id: 670041415,
  offer_name: "Banana IT TH - CPS",
  aff_sub1: "",
  adv_sub1: "SO-77812",
  adv_sub2: "",
  adv_sub3: "",
  adv_sub4: "",
  adv_sub5: "",
  datetime_conversion: "2026-10-14T05:00:00.000Z",
  conversion_status: "pending",
  currency: "THB",
  sale_amount: "1290.00",
  payout: "64.50",
  createdAt: "2026-10-14T05:00:00.000Z",
  updatedAt: "2026-10-15T05:00:00.000Z",
};

/** What the admin axios client rejects with: the response's status and body. */
function answer(status: number, data: unknown) {
  return { status, data };
}

async function syncNow(id: string) {
  const user = userEvent.setup();
  render(<ConversionTable />);
  await user.type(
    await screen.findByRole("textbox", { name: "Conversion id or ids" }),
    id,
  );
  await user.click(screen.getByRole("button", { name: "Sync now" }));
}

describe("ConversionTable > Sync now (#5211)", () => {
  beforeEach(() => {
    mocks.clearError.mockReset();
    mocks.replace.mockReset();
    mocks.push.mockReset();
    mocks.patch.mockReset();
    mocks.toastError.mockReset();
    mocks.toastSuccess.mockReset();
    mocks.getConversion.mockReset().mockResolvedValue({
      data: [],
      pagination: { page: 1, limit: 10, total: 0, totalPages: 1 },
    });
    mocks.searchParams = new URLSearchParams();
    mocks.countrySet = "all";
  });

  afterEach(() => {
    cleanup();
  });

  it("given the partner re-read switch refuses > then the admin sees the server's words", async () => {
    mocks.patch.mockRejectedValue(
      answer(403, { statusCode: 403, message: SWITCH_OFF }),
    );

    await syncNow("670041412");

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(SWITCH_OFF),
    );
    expect(mocks.patch.mock.calls).toEqual([
      ["/admin/update-conversion/670041412", {}],
    ]);
  });

  it("given a failure with no words > then the admin is told it did not sync", async () => {
    mocks.patch.mockRejectedValue(answer(500, {}));

    await syncNow("670041412");

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(
        "Could not sync this conversion.",
      ),
    );
  });

  it("given a conversion outside the admin's markets > then Sync now shows the server's words, with no Try again (#5211)", async () => {
    mocks.countrySet = ["TH"];
    mocks.patch.mockRejectedValue(
      answer(403, { statusCode: 403, message: OUT_OF_MARKETS }),
    );

    await syncNow("670041413");

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(OUT_OF_MARKETS),
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.patch.mock.calls).toEqual([
      ["/admin/update-conversion/670041413", {}],
    ]);
    expect(
      screen.queryByRole("button", { name: /try again|retry/i }),
    ).toBeNull();
  });

  it("given a row the server keeps for head office > then Re-sync shows the server's words, with no Try again (#5211)", async () => {
    const user = userEvent.setup();
    mocks.countrySet = ["TH"];
    mocks.getConversion.mockResolvedValue({
      data: [NO_MARKET_ROW],
      pagination: { page: 1, limit: 10, total: 1, totalPages: 1 },
    });
    mocks.patch.mockRejectedValue(
      answer(403, { statusCode: 403, message: OUT_OF_MARKETS }),
    );
    render(<ConversionTable />);

    await user.click(await screen.findByRole("button", { name: "Re-sync" }));

    await waitFor(() =>
      expect(mocks.toastError).toHaveBeenCalledWith(OUT_OF_MARKETS),
    );
    expect(mocks.toastError).toHaveBeenCalledTimes(1);
    expect(mocks.patch.mock.calls).toEqual([
      ["/admin/update-conversion/670041415"],
    ]);
    expect(
      screen.queryByRole("button", { name: /try again|retry/i }),
    ).toBeNull();
  });
});
