// @vitest-environment happy-dom
/**
 * Withdraw fee coupons redesign (#4238): one render test per drawn state 1A–1F,
 * plus viewer permission and outside-markets refusal.
 */
import React from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ADMIN_V2_OUT_OF_SCOPE_MESSAGE } from "@gogocash/contracts";

const api = vi.hoisted(() => ({
  listFeeCoupons: vi.fn(),
  getFeeCouponsSummary: vi.fn(),
  createFeeCoupon: vi.fn(),
  updateFeeCoupon: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("./feeCouponApi", () => ({
  listFeeCoupons: api.listFeeCoupons,
  getFeeCouponsSummary: api.getFeeCouponsSummary,
  createFeeCoupon: api.createFeeCoupon,
  updateFeeCoupon: api.updateFeeCoupon,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
    apiRole: perms.role === "viewer" ? "viewer" : "approver",
    role: perms.role,
  }),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import FeeCouponEditor from "./FeeCouponEditor";
import FeeCouponsPage from "./FeeCouponsPage";
import {
  FIXTURE_CODE_USED,
  FIXTURE_FEE_COUPONS,
  FIXTURE_SAVE_REFUSED,
  FIXTURE_SUMMARY,
} from "./feeCouponFixtures";
import { emptyFeeCouponForm } from "./feeCouponsModel";

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <FeeCouponsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  api.listFeeCoupons.mockResolvedValue({
    data: FIXTURE_FEE_COUPONS,
    total: FIXTURE_FEE_COUPONS.length,
    page: 1,
    limit: 100,
  });
  api.getFeeCouponsSummary.mockResolvedValue({ summary: FIXTURE_SUMMARY });
  api.createFeeCoupon.mockResolvedValue(FIXTURE_FEE_COUPONS[0]);
  api.updateFeeCoupon.mockResolvedValue(FIXTURE_FEE_COUPONS[1]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("FeeCouponsPage: drawn states", () => {
  it("1A Withdraw fee coupons", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("12 free withdrawals")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", {
        level: 1,
        name: "Withdraw fee coupons",
      }),
    ).toBeTruthy();
    expect(screen.getAllByText("Full fee waiver").length).toBeGreaterThan(0);
    expect(screen.getByText("Made by the system")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add a fee coupon" }),
    ).toBeTruthy();
    expect(screen.getAllByText(/740\.00 THB/).length).toBeGreaterThan(0);
  });

  it("1B Add, code already used", async () => {
    const user = userEvent.setup();
    api.createFeeCoupon.mockRejectedValue(new Error(FIXTURE_CODE_USED));
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Add a fee coupon" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Add a fee coupon" }));
    expect(
      screen.getByRole("heading", { name: "Add a fee coupon" }),
    ).toBeTruthy();
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Clash");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(screen.getByText(FIXTURE_CODE_USED)).toBeTruthy();
    });
    expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  });

  it("1C Saved", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Add a fee coupon" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Add a fee coupon" }));
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Team perk");
    await user.click(screen.getByRole("button", { name: "Add" }));
    await waitFor(() => {
      expect(screen.getByText(/Saved Team perk/)).toBeTruthy();
    });
  });

  it("1D None yet", async () => {
    api.listFeeCoupons.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      limit: 100,
    });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No fee coupons yet")).toBeTruthy();
    });
  });

  it("1E Loading", () => {
    api.listFeeCoupons.mockReturnValue(new Promise(() => {}));
    api.getFeeCouponsSummary.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading withdraw fee coupons")).toBeTruthy();
    expect(screen.getByText("Loading fee coupons")).toBeTruthy();
  });

  it("1F Could not load", async () => {
    api.listFeeCoupons.mockRejectedValue(new Error("Upstream timed out"));
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(/Could not load fee coupons/i)).toBeTruthy();
    });
    expect(screen.getByText(/Upstream timed out/)).toBeTruthy();
  });
});

describe("FeeCouponsPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no Add or Edit", async () => {
    perms.role = "viewer";
    perms.denied.add("coupon:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("12 free withdrawals")).toBeTruthy();
    });
    expect(
      screen.queryByRole("button", { name: "Add a fee coupon" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });

  it("outside markets shows the refused words for list and frames", async () => {
    api.listFeeCoupons.mockRejectedValue(
      new Error(ADMIN_V2_OUT_OF_SCOPE_MESSAGE),
    );
    renderPage();
    await waitFor(() => {
      expect(screen.getByText(ADMIN_V2_OUT_OF_SCOPE_MESSAGE)).toBeTruthy();
    });
    expect(
      screen.queryByRole("button", { name: "Add a fee coupon" }),
    ).toBeNull();
  });

  it("a refused save shows its words", () => {
    render(
      <FeeCouponEditor
        open
        mode="add"
        form={emptyFeeCouponForm()}
        editingId={null}
        onChange={() => {}}
        onClose={() => {}}
        onSave={() => {}}
        error={FIXTURE_SAVE_REFUSED}
      />,
    );
    expect(screen.getByText(FIXTURE_SAVE_REFUSED)).toBeTruthy();
  });
});

describe("FeeCouponsPage: an edit sends only what changed (#5157)", () => {
  function rowOf(name: string): HTMLElement {
    return screen.getByText(name).closest('[role="row"]') as HTMLElement;
  }

  it("a rename sends exactly { name }, so a coupon saved on UTC days keeps its window", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowOf("Half fee")).getByRole("button", { name: "Edit" }),
    );
    await user.clear(screen.getByLabelText("Name"));
    await user.type(screen.getByLabelText("Name"), "Half fee two");
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-percent",
      { name: "Half fee two" },
    ]);
    expect(api.createFeeCoupon).not.toHaveBeenCalled();
    expect(await screen.findByText(/Saved Half fee two/)).toBeTruthy();
  });

  it("changing only Ends sends only end_at, to the last millisecond of that Bangkok day", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowOf("Half fee")).getByRole("button", { name: "Edit" }),
    );
    // Saved on UTC days: 2026-10-01T00:00Z is 07:00 on 1 Oct and
    // 2026-12-31T23:59:59Z is 06:59 on 1 Jan 2027, Bangkok.
    expect(screen.getByLabelText("Starts")).toHaveValue("2026-10-01");
    expect(screen.getByLabelText("Ends")).toHaveValue("2027-01-01");
    fireEvent.change(screen.getByLabelText("Ends"), {
      target: { value: "2026-12-31" },
    });
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-percent",
      { end_at: "2026-12-31T16:59:59.999Z" },
    ]);
  });

  it("Switch off sends { disabled: true } alone and opens no panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowOf("Half fee")).getByRole("button", { name: "Switch off" }),
    );
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-percent",
      { disabled: true },
    ]);
    expect(api.createFeeCoupon).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("Switch on sends { disabled: false } alone", async () => {
    const user = userEvent.setup();
    api.listFeeCoupons.mockResolvedValue({
      data: [
        {
          ...FIXTURE_FEE_COUPONS[1]!,
          _id: "wfc-off",
          code: "OFF20",
          name: "Paused perk",
          disabled: true,
        },
      ],
      total: 1,
      page: 1,
      limit: 100,
    });
    renderPage();
    await screen.findByText("Paused perk");
    await user.click(
      within(rowOf("Paused perk")).getByRole("button", { name: "Switch on" }),
    );
    await waitFor(() => {
      expect(api.updateFeeCoupon).toHaveBeenCalledTimes(1);
    });
    expect(api.updateFeeCoupon.mock.calls[0]).toStrictEqual([
      "wfc-off",
      { disabled: false },
    ]);
  });

  it("a refused switch shows the server's words", async () => {
    const user = userEvent.setup();
    // The axios interceptor rejects with the response: { status, data }.
    api.updateFeeCoupon.mockRejectedValue({
      status: 403,
      data: {
        statusCode: 403,
        message:
          "Unlimited, waive, fixed, and 100% fee coupons require a superadmin.",
      },
    });
    renderPage();
    await screen.findByText("Half fee");
    await user.click(
      within(rowOf("Half fee")).getByRole("button", { name: "Switch off" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Unlimited, waive, fixed, and 100% fee coupons require a superadmin.",
    );
  });

  it("a viewer gets no Switch off or Switch on", async () => {
    perms.role = "viewer";
    perms.denied.add("coupon:manage");
    renderPage();
    await screen.findByText("Half fee");
    expect(screen.queryByRole("button", { name: "Switch off" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch on" })).toBeNull();
  });
});
