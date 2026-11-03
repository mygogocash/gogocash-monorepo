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
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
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
});
