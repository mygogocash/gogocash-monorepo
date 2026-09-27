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

describe("WithdrawFeeCouponTable — System-issued (Daily Rewards) filter", () => {
  const MEMBER_ID = "64b7f0c2a1b2c3d4e5f60718";
  const systemBase: WithdrawFeeCoupon = {
    _id: "sys-unused",
    assigned_user_id: MEMBER_ID,
    code: "FREEWD0123456789",
    currency: "THB",
    disabled: false,
    discount_mode: "waive",
    discount_value: 0,
    end_at: "2099-10-27T16:59:59.999Z",
    name: "Free withdrawal (Daily Rewards)",
    quantity: 1,
    quantity_used: 0,
    source: "daily_checkin",
    start_at: "2099-09-27T05:00:00.000Z",
    unlimited_quantity: false,
    usage_per_user: 1,
  };
  const systemRows: WithdrawFeeCoupon[] = [
    systemBase,
    {
      ...systemBase,
      _id: "sys-redeemed",
      code: "FREEWDABCDEFGHJK",
      quantity_used: 1,
    },
    {
      ...systemBase,
      _id: "sys-disabled",
      code: "FREEWDMNPQRSTVWX",
      disabled: true,
    },
  ];

  function mockListsBySource() {
    api.get.mockImplementation(
      (_url: string, config: { params: { source?: string } }) =>
        Promise.resolve(
          config.params.source === "daily_checkin"
            ? {
                data: {
                  data: systemRows,
                  limit: 100,
                  page: 1,
                  total: systemRows.length,
                },
              }
            : listResponse(),
        ),
    );
  }

  async function openSystemView() {
    await userEvent.selectOptions(
      await screen.findByRole("combobox", { name: "Coupon source" }),
      "daily_checkin",
    );
    return screen.findByText("FREEWD0123456789");
  }

  beforeEach(() => {
    permissions.apiRole = "viewer";
    permissions.can.mockReset().mockReturnValue(false);
    api.get.mockReset();
    api.patch.mockReset().mockResolvedValue({ data: systemBase });
    api.post.mockReset();
    mockListsBySource();
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("defaults to team coupons and sends no source param", async () => {
    renderTable();
    expect(await screen.findByText("SAVE10")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Coupon source" })).toHaveValue(
      "admin",
    );
    for (const [, config] of api.get.mock.calls) {
      expect(config.params).not.toHaveProperty("source");
    }
  });

  it("opts in to system-issued coupons and shows member, Bangkok expiry and redemption", async () => {
    permissions.can.mockReturnValue(true);
    renderTable();
    await openSystemView();

    expect(api.get).toHaveBeenLastCalledWith("/admin/withdraw-fee-coupons", {
      params: {
        limit: 100,
        page: 1,
        search: undefined,
        source: "daily_checkin",
      },
      signal: expect.any(AbortSignal),
    });
    const memberLinks = screen.getAllByRole("link", { name: MEMBER_ID });
    expect(memberLinks[0]).toHaveAttribute(
      "href",
      `/users?search=${MEMBER_ID}`,
    );
    expect(
      screen.getByRole("columnheader", { name: "Expires (Bangkok)" }),
    ).toBeInTheDocument();
    expect(screen.getAllByText("27/10/2099")).toHaveLength(3);
    expect(screen.getByText("Unused")).toBeInTheDocument();
    expect(screen.getByText("Redeemed")).toBeInTheDocument();
    expect(screen.getByText("Disabled")).toBeInTheDocument();

    // Terms are fixed at issue: no create shortcuts and no full edit form.
    expect(
      screen.queryByRole("button", { name: "Create fee coupon" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "12 free withdrawals" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();

    await userEvent.selectOptions(
      screen.getByRole("combobox", { name: "Coupon source" }),
      "admin",
    );
    expect(await screen.findByText("SAVE10")).toBeInTheDocument();
    expect(api.get).toHaveBeenLastCalledWith("/admin/withdraw-fee-coupons", {
      params: { limit: 25, page: 1, search: undefined },
      signal: expect.any(AbortSignal),
    });
  });

  it("bulk-disables the selected enabled coupons with disabled-only PATCHes", async () => {
    permissions.apiRole = "superadmin";
    permissions.can.mockReturnValue(true);
    renderTable();
    await openSystemView();

    expect(
      screen.getByRole("checkbox", { name: "Select coupon FREEWDMNPQRSTVWX" }),
    ).toBeDisabled();
    const bulkButton = screen.getByRole("button", {
      name: "Disable selected (0)",
    });
    expect(bulkButton).toBeDisabled();

    await userEvent.click(
      screen.getByRole("checkbox", {
        name: "Select all enabled coupons on this page",
      }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Disable selected (2)" }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Disable 2 Daily Rewards coupons?",
      }),
    ).toBeInTheDocument();

    const getCallsBefore = api.get.mock.calls.length;
    await userEvent.click(
      screen.getByRole("button", { name: "Disable 2 coupons" }),
    );

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Disabled 2 of 2 coupons.",
    );
    expect(api.patch).toHaveBeenCalledTimes(2);
    expect(api.patch).toHaveBeenCalledWith(
      "/admin/withdraw-fee-coupons/sys-unused",
      { disabled: true },
    );
    expect(api.patch).toHaveBeenCalledWith(
      "/admin/withdraw-fee-coupons/sys-redeemed",
      { disabled: true },
    );
    await waitFor(() =>
      expect(api.get.mock.calls.length).toBeGreaterThan(getCallsBefore),
    );
    expect(
      screen.getByRole("button", { name: "Disable selected (0)" }),
    ).toBeInTheDocument();
  });

  it("shows the server reason for rows that failed and keeps them selected", async () => {
    permissions.apiRole = "superadmin";
    permissions.can.mockReturnValue(true);
    api.patch.mockImplementation((url: string) =>
      url.endsWith("/sys-redeemed")
        ? Promise.reject({
            response: {
              data: {
                message: "Coupon not found",
              },
            },
          })
        : Promise.resolve({ data: systemBase }),
    );
    renderTable();
    await openSystemView();

    await userEvent.click(
      screen.getByRole("checkbox", {
        name: "Select all enabled coupons on this page",
      }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Disable selected (2)" }),
    );
    await userEvent.click(
      await screen.findByRole("button", { name: "Disable 2 coupons" }),
    );

    expect(await screen.findByRole("status")).toHaveTextContent(
      "Disabled 1 of 2 coupons.",
    );
    expect(screen.getByRole("alert")).toHaveTextContent("Coupon not found");
    expect(
      await screen.findByRole("button", { name: "Disable selected (1)" }),
    ).toBeInTheDocument();
  });

  it("gives a viewer the read-only system view", async () => {
    renderTable();
    await openSystemView();

    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Disable/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Enable" })).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(
      "Only a superadmin can enable or disable these coupons.",
    );
  });

  // Owner decision 2026-09-27: only superadmins may disable system-issued
  // Daily Rewards coupons. The API refuses any other role (every change to a
  // waive coupon is superadmin-only), so the table must not offer it.
  it("keeps the system view read-only for a coupon:manage approver", async () => {
    permissions.apiRole = "approver";
    permissions.can.mockReturnValue(true);
    renderTable();
    await openSystemView();

    expect(screen.getByText("FREEWDABCDEFGHJK")).toBeInTheDocument();
    expect(screen.queryByRole("checkbox")).toBeNull();
    expect(screen.queryByRole("button", { name: /Disable/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Enable" })).toBeNull();
    expect(screen.queryByRole("columnheader", { name: "Actions" })).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(
      "Only a superadmin can enable or disable these coupons. Ask a superadmin to revoke them during an incident.",
    );
    expect(api.patch).not.toHaveBeenCalled();
  });

  it.each(["superadmin", "super_admin"])(
    "offers enable, disable and bulk disable to a %s",
    async (apiRole) => {
      permissions.apiRole = apiRole;
      permissions.can.mockReturnValue(true);
      renderTable();
      await openSystemView();

      expect(screen.queryByRole("note")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Disable selected (0)" }),
      ).toBeInTheDocument();
      expect(
        screen.getByRole("checkbox", {
          name: "Select all enabled coupons on this page",
        }),
      ).toBeEnabled();
      expect(screen.getAllByRole("button", { name: "Disable" })).toHaveLength(
        2,
      );
      await userEvent.click(screen.getByRole("button", { name: "Enable" }));
      await waitFor(() =>
        expect(api.patch).toHaveBeenCalledWith(
          "/admin/withdraw-fee-coupons/sys-disabled",
          { disabled: false },
        ),
      );
    },
  );

  it("never offers the full edit form for a system-issued row", async () => {
    permissions.can.mockReturnValue(true);
    api.get.mockResolvedValue({
      data: {
        data: [activeCoupon, { ...systemBase, _id: "sys-leaked" }],
        limit: 25,
        page: 1,
        total: 2,
      },
    });
    renderTable();
    expect(await screen.findByText("SAVE10")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Edit" })).toHaveLength(1);
  });

  it.each([
    ["approver", 1],
    ["superadmin", 2],
  ] as const)(
    "shows a system-issued row's toggle in the team view only to a superadmin (%s)",
    async (apiRole, toggles) => {
      permissions.apiRole = apiRole;
      permissions.can.mockReturnValue(true);
      api.get.mockResolvedValue({
        data: {
          data: [activeCoupon, { ...systemBase, _id: "sys-leaked" }],
          limit: 25,
          page: 1,
          total: 2,
        },
      });
      renderTable();
      expect(await screen.findByText("SAVE10")).toBeInTheDocument();
      expect(screen.getAllByRole("button", { name: "Disable" })).toHaveLength(
        toggles,
      );
    },
  );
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
