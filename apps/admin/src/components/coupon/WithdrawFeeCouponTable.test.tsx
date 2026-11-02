// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn() }));
const permissions = vi.hoisted(() => ({ apiRole: "viewer", can: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({ default: api }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: permissions.apiRole,
    can: permissions.can,
    ready: true,
  }),
}));

import WithdrawFeeCouponTable, {
  getWithdrawFeeCouponStatus,
  type WithdrawFeeCoupon,
} from "./WithdrawFeeCouponTable";

const activeCoupon: WithdrawFeeCoupon = {
  _id: "coupon-1",
  code: "SAVE10",
  currency: "THB",
  disabled: false,
  discount_mode: "fixed",
  discount_value: 10,
  end_at: "2026-08-01T23:59:59.000Z",
  name: "Save ten",
  quantity: 100,
  quantity_used: 2,
  start_at: "2026-07-01T00:00:00.000Z",
  unlimited_quantity: false,
  usage_per_user: 1,
};

function listResponse(
  overrides: Partial<{ page: number; total: number }> = {},
) {
  return {
    data: {
      data: [activeCoupon],
      limit: 25,
      page: overrides.page ?? 1,
      total: overrides.total ?? 75,
    },
  };
}

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <WithdrawFeeCouponTable />
    </QueryClientProvider>,
  );
}

describe("WithdrawFeeCouponTable", () => {
  beforeEach(() => {
    permissions.apiRole = "viewer";
    permissions.can.mockReset().mockReturnValue(false);
    api.get.mockReset().mockResolvedValue(listResponse());
    api.patch.mockReset().mockResolvedValue({ data: activeCoupon });
    api.post.mockReset().mockResolvedValue({ data: activeCoupon });
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("lets operators with coupon:manage create and disable fee coupons", async () => {
    permissions.can.mockReturnValue(true);
    renderTable();

    expect(await screen.findByText("SAVE10")).toBeInTheDocument();
    expect(permissions.can).toHaveBeenCalledWith("coupon:manage");
    expect(
      screen.getByRole("button", { name: "Create fee coupon" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "12 free withdrawals" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Disable" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Edit" })).toBeInTheDocument();
    expect(screen.getByText("1 use")).toBeInTheDocument();
  });

  it("keeps coupon writes hidden from a viewer", async () => {
    permissions.apiRole = "viewer";
    renderTable();

    expect(await screen.findByText("SAVE10")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Create fee coupon" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Disable" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "12 free withdrawals" }),
    ).toBeNull();
  });

  it("queries beyond the first 50 rows and debounces server search", async () => {
    renderTable();
    expect(await screen.findByText("SAVE10")).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith("/admin/withdraw-fee-coupons", {
      params: { limit: 25, page: 1, search: undefined },
      signal: expect.any(AbortSignal),
    });

    api.get.mockClear();
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search fee coupons" }),
      {
        target: { value: "holiday" },
      },
    );
    expect(api.get).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith("/admin/withdraw-fee-coupons", {
        params: { limit: 25, page: 1, search: "holiday" },
        signal: expect.any(AbortSignal),
      }),
    );

    api.get.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith("/admin/withdraw-fee-coupons", {
        params: { limit: 25, page: 2, search: "holiday" },
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("surfaces the real API reason when enable or disable fails", async () => {
    permissions.can.mockReturnValue(true);
    api.patch.mockRejectedValueOnce({
      response: {
        data: { message: "Coupon is attached to a pending withdrawal." },
      },
    });
    renderTable();

    await userEvent.click(
      await screen.findByRole("button", { name: "Disable" }),
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Coupon is attached to a pending withdrawal.",
    );
  });

  it("lets operators generate a code or type a custom one", async () => {
    permissions.can.mockReturnValue(true);
    renderTable();
    await userEvent.click(
      await screen.findByRole("button", { name: "Create fee coupon" }),
    );
    const codeField = screen.getByRole("textbox", { name: "Coupon code" });
    expect(codeField).toBeDisabled();
    expect((codeField as HTMLInputElement).value).toMatch(/^GGC[A-Z2-9]{6}$/);
    const first = (codeField as HTMLInputElement).value;
    await userEvent.click(screen.getByRole("button", { name: "Generate" }));
    expect((codeField as HTMLInputElement).value).not.toBe(first);
    await userEvent.click(screen.getByRole("radio", { name: "Custom" }));
    expect(codeField).toBeEnabled();
    await userEvent.clear(codeField);
    await userEvent.type(codeField, "team12");
    expect(codeField).toHaveValue("TEAM12");
  });

  it("prefills a 12-use full fee waiver for the team coupon", async () => {
    permissions.can.mockReturnValue(true);
    renderTable();
    await userEvent.click(
      await screen.findByRole("button", { name: "12 free withdrawals" }),
    );

    expect(screen.getByDisplayValue("12 free withdrawals")).toBeInTheDocument();
    expect(screen.getByDisplayValue("12")).toBeInTheDocument();
    expect(
      screen.getByRole("combobox", { name: /Discount mode/i }),
    ).toHaveValue("waive");

    await userEvent.click(screen.getByRole("button", { name: "Save coupon" }));
    await waitFor(() => expect(api.post).toHaveBeenCalled());
    const payload = api.post.mock.calls[0][1] as {
      discount_mode: string;
      usage_per_user: number;
      name: string;
    };
    expect(payload.discount_mode).toBe("waive");
    expect(payload.usage_per_user).toBe(12);
    expect(payload.name).toBe("12 free withdrawals");
  });

  it("PATCHes an existing fee coupon from Edit", async () => {
    permissions.can.mockReturnValue(true);
    renderTable();
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(
      screen.getByRole("heading", { name: "Edit withdraw-fee coupon" }),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByDisplayValue("Save ten"), {
      target: { value: "Save ten still" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save coupon" }));
    await waitFor(() =>
      expect(api.patch).toHaveBeenCalledWith(
        "/admin/withdraw-fee-coupons/coupon-1",
        expect.objectContaining({ name: "Save ten still" }),
      ),
    );
  });
});

describe("WithdrawFeeCouponTable: Bangkok days, and an edit sends only what changed (#5157)", () => {
  // Saved on Bangkok days, 01/11/2026 to 30/11/2026.
  const bangkokCoupon: WithdrawFeeCoupon = {
    ...activeCoupon,
    _id: "coupon-bkk",
    code: "BKK30",
    name: "November perk",
    start_at: "2026-10-31T17:00:00.000Z",
    end_at: "2026-11-30T16:59:59.999Z",
  };

  beforeEach(() => {
    permissions.can.mockReset().mockReturnValue(true);
    api.get.mockReset().mockResolvedValue(listResponse());
    api.patch.mockReset().mockResolvedValue({ data: activeCoupon });
    api.post.mockReset().mockResolvedValue({ data: activeCoupon });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("a rename sends exactly { name }, so the UTC-day window and the on/off state stay as stored", async () => {
    renderTable();
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    fireEvent.change(screen.getByDisplayValue("Save ten"), {
      target: { value: "Save ten still" },
    });
    await userEvent.click(screen.getByRole("button", { name: "Save coupon" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(api.patch.mock.calls[0]).toStrictEqual([
      "/admin/withdraw-fee-coupons/coupon-1",
      { name: "Save ten still" },
    ]);
    expect(api.post).not.toHaveBeenCalled();
  });

  it("Save with nothing changed sends an empty body", async () => {
    renderTable();
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    await userEvent.click(screen.getByRole("button", { name: "Save coupon" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(api.patch.mock.calls[0]).toStrictEqual([
      "/admin/withdraw-fee-coupons/coupon-1",
      {},
    ]);
  });

  it("an Edit shows Bangkok days, and a changed End date sends only end_at to the last millisecond of that day", async () => {
    api.get.mockResolvedValue({
      data: { data: [bangkokCoupon], limit: 25, page: 1, total: 1 },
    });
    renderTable();
    await userEvent.click(await screen.findByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Start date")).toHaveValue("2026-11-01");
    const end = screen.getByLabelText("End date");
    expect(end).toHaveValue("2026-11-30");
    await userEvent.clear(end);
    await userEvent.type(end, "2026-12-15");
    // The picker commits typed text on blur.
    await userEvent.click(screen.getByDisplayValue("November perk"));
    await userEvent.click(screen.getByRole("button", { name: "Save coupon" }));
    await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
    expect(api.patch.mock.calls[0]).toStrictEqual([
      "/admin/withdraw-fee-coupons/coupon-bkk",
      { end_at: "2026-12-15T16:59:59.999Z" },
    ]);
  });

  it("an Add saves the default days as Bangkok days, even at 01:30 Bangkok", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-31T18:30:00.000Z"));
    renderTable();
    await userEvent.click(
      await screen.findByRole("button", { name: "Create fee coupon" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save coupon" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0][1]).toMatchObject({
      currency: "THB",
      applies_to: ["bank_transfer"],
      start_at: "2026-10-31T17:00:00.000Z",
      end_at: "2026-12-01T16:59:59.999Z",
    });
  });

  it("the 12 free withdrawals preset ends 365 Bangkok days on", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-31T18:30:00.000Z"));
    renderTable();
    await userEvent.click(
      await screen.findByRole("button", { name: "12 free withdrawals" }),
    );
    await userEvent.click(screen.getByRole("button", { name: "Save coupon" }));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0][1]).toMatchObject({
      start_at: "2026-10-31T17:00:00.000Z",
      end_at: "2027-11-01T16:59:59.999Z",
    });
  });
});

describe("getWithdrawFeeCouponStatus", () => {
  const now = new Date("2026-07-18T12:00:00.000Z");

  it.each([
    [{ ...activeCoupon, disabled: true }, "Disabled"],
    [{ ...activeCoupon, start_at: "2026-07-19T00:00:00.000Z" }, "Scheduled"],
    [{ ...activeCoupon, end_at: "2026-07-17T23:59:59.000Z" }, "Expired"],
    [{ ...activeCoupon, quantity: 2, quantity_used: 2 }, "Exhausted"],
    [activeCoupon, "Active"],
  ] as const)("maps lifecycle state to %s", (coupon, expected) => {
    expect(getWithdrawFeeCouponStatus(coupon, now)).toBe(expected);
  });
});
