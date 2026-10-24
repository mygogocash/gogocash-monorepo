// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Permission } from "@/lib/rbac";
import { ROLE_PERMISSIONS } from "@/lib/rbac/permissions";
import type { ResponseWithdraws } from "@/types/api";

const h = vi.hoisted(() => ({
  search: "",
  push: vi.fn(),
  replace: vi.fn(),
  getWithdraws: vi.fn(),
  getWithdrawSummary: vi.fn(),
  markWithdrawPaid: vi.fn(),
  patch: vi.fn(),
  perms: {
    apiRole: "approver" as string | undefined,
    role: "admin" as string,
    countrySet: "all" as unknown,
  },
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: h.push, replace: h.replace }),
  useSearchParams: () => new URLSearchParams(h.search),
}));
vi.mock("@/lib/api", () => ({
  apiClient: {
    getWithdraws: h.getWithdraws,
    getWithdrawSummary: h.getWithdrawSummary,
    markWithdrawPaid: h.markWithdrawPaid,
  },
}));
vi.mock("@/lib/axios/client", () => ({ default: { patch: h.patch } }));
vi.mock("@/hooks/useLiveMarketFilterOptions", () => ({
  useLiveMarketFilterOptions: () => ({
    options: [
      { value: "", label: "All markets" },
      { value: "TH", label: "TH — Thailand" },
    ],
  }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: h.perms.apiRole,
    countrySet: h.perms.countrySet,
    can: (permission: Permission) =>
      (
        ROLE_PERMISSIONS[h.perms.role as keyof typeof ROLE_PERMISSIONS] ?? []
      ).includes(permission),
  }),
}));

import { formatDateTimeLine } from "../format";
import WithdrawPage from "./WithdrawPage";
import {
  approvedBank,
  awaitingBank,
  pendingBank,
  summary,
} from "./withdrawFixtures";

function page(
  data: ResponseWithdraws["data"],
  total = data.length,
): ResponseWithdraws {
  return {
    data,
    pagination: { page: 1, limit: 10, total, totalPages: 1 },
  };
}

function renderPage() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <WithdrawPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  h.search = "";
  h.perms.apiRole = "approver";
  h.perms.role = "admin";
  h.perms.countrySet = "all";
  h.getWithdraws.mockResolvedValue(
    page([pendingBank, awaitingBank, approvedBank], 38),
  );
  h.getWithdrawSummary.mockResolvedValue(summary);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("WithdrawPage: overview", () => {
  it("loading > the frames show dashes and the list says it is loading", () => {
    h.getWithdraws.mockReturnValue(new Promise(() => {}));
    h.getWithdrawSummary.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByRole("heading", { name: "Withdrawal requests" }));
    expect(screen.getByRole("status").textContent).toBe("Loading requests…");
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(2);
  });

  it("data > Pending and Transferred frames carry the one THB line, the oldest wait and the method shares", async () => {
    renderPage();
    const pending = await screen.findByRole("button", {
      name: "Pending: 3 requests, ≈ 7,095.00 THB to transfer. Opens the pending requests.",
    });
    expect(pending.textContent).toContain(
      `Oldest waiting since ${formatDateTimeLine(summary.pending.oldestAt)}`,
    );
    expect(
      screen.getByRole("button", {
        name: "Transferred: 28 requests, ≈ 54,920.00 THB. Opens transferred requests.",
      }),
    );
    const promptPay = screen.getByRole("button", {
      name: "PromptPay: 8 requests, 16,520.00 THB, 29% of transferred. Opens PromptPay transfers.",
    });
    expect(promptPay.getAttribute("aria-pressed")).toBeNull();
    expect(
      screen.getByRole("img", {
        name: "Bank transfer 18, PromptPay 8, Crypto 2",
      }),
    );
    expect(h.getWithdrawSummary).toHaveBeenCalledWith(undefined);
  });

  it("data > All requests: member, pay to, transfer with its legs, and the guide's pill", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "All requests" });
    const row = within(table).getAllByRole("row")[1];
    expect(within(row).getByText("somchai.p")).toBeTruthy();
    expect(
      within(row).getByRole("button", {
        name: "Copy user ID of somchai.p",
      }),
    ).toBeTruthy();
    expect(within(row).getByText("Kasikorn Bank")).toBeTruthy();
    expect(within(row).getByText("1,980.00 THB")).toBeTruthy();
    expect(
      within(row).getByText("GGC 1,500.00 · MCB 500.00 · Fee 20.00"),
    ).toBeTruthy();
    expect(within(row).getByText("Pending")).toBeTruthy();
    expect(screen.getByText("38 total")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "View request from mali.t" }),
    ).toBeTruthy();
    expect(h.getWithdraws).toHaveBeenCalledWith({
      status: undefined,
      method: undefined,
      market: undefined,
      search: undefined,
      page: 1,
      limit: 10,
    });
  });

  it("a frame opens its view: Pending, and PromptPay on the Transferred page", async () => {
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", { name: /^Pending: 3 requests/ }),
    );
    expect(h.push).toHaveBeenCalledWith("/withdraw?view=pending&tab=review", {
      scroll: false,
    });
    fireEvent.click(screen.getByRole("button", { name: /^PromptPay: 8/ }));
    expect(h.push).toHaveBeenCalledWith(
      "/withdraw?view=transferred&tab=promptpay",
      { scroll: false },
    );
  });

  it("the filter row writes the URL, so the view is linkable", async () => {
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    fireEvent.change(screen.getByLabelText("Status"), {
      target: { value: "returned" },
    });
    expect(h.replace).toHaveBeenCalledWith("/withdraw?status=returned", {
      scroll: false,
    });
    fireEvent.change(screen.getByLabelText("Payout method"), {
      target: { value: "promptpay" },
    });
    expect(h.replace).toHaveBeenCalledWith("/withdraw?method=promptpay", {
      scroll: false,
    });
  });

  it("filters from the URL reach the list and the frames", async () => {
    h.search = "status=pending&method=crypto&market=TH";
    renderPage();
    await screen.findByRole("table", { name: "All requests" });
    expect(h.getWithdraws).toHaveBeenCalledWith(
      expect.objectContaining({
        status: "pending",
        method: "crypto",
        market: "TH",
      }),
    );
    expect(h.getWithdrawSummary).toHaveBeenCalledWith("TH");
  });

  it("search waits for the admin to stop typing, then asks page 1", async () => {
    vi.useFakeTimers();
    try {
      renderPage();
      await act(async () => {});
      fireEvent.change(screen.getByRole("searchbox"), {
        target: { value: "somchai" },
      });
      expect(h.getWithdraws).not.toHaveBeenCalledWith(
        expect.objectContaining({ search: "somchai" }),
      );
      await act(async () => {
        vi.advanceTimersByTime(300);
      });
      expect(h.getWithdraws).toHaveBeenCalledWith(
        expect.objectContaining({ search: "somchai", page: 1 }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("error > the API's reason, and Try again asks again", async () => {
    h.getWithdraws.mockRejectedValue({
      response: { data: { message: "Withdraw service is unavailable." } },
    });
    renderPage();
    const alert = await screen.findByText("Withdraw service is unavailable.");
    expect(alert.closest("[role=alert]")).toBeTruthy();
    const calls = h.getWithdraws.mock.calls.length;
    h.getWithdraws.mockResolvedValue(page([pendingBank]));
    fireEvent.click(screen.getAllByRole("button", { name: "Try again" })[0]);
    expect(await screen.findByRole("table", { name: "All requests" }));
    expect(h.getWithdraws.mock.calls.length).toBeGreaterThan(calls);
  });

  it("empty > an empty line, never an empty table", async () => {
    h.getWithdraws.mockResolvedValue(page([]));
    renderPage();
    expect(
      await screen.findByText("No requests match these filters."),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("an admin with no market in scope asks the API nothing, as the old page", () => {
    h.perms.countrySet = [];
    renderPage();
    expect(h.getWithdraws).not.toHaveBeenCalled();
    expect(h.getWithdrawSummary).not.toHaveBeenCalled();
    expect(screen.getByText("No requests match these filters.")).toBeTruthy();
  });
});

describe("WithdrawPage: sub-pages", () => {
  it("Pending › To review lists pending oldest first, with both tab counts", async () => {
    h.search = "view=pending&tab=review";
    h.getWithdraws.mockImplementation(async (query) =>
      query.status === "awaiting_payout_details"
        ? page([awaitingBank], 1)
        : page([pendingBank], 3),
    );
    renderPage();
    expect(await screen.findByRole("table", { name: "To review" }));
    expect(h.getWithdraws).toHaveBeenCalledWith({
      status: "pending",
      method: undefined,
      market: undefined,
      sort: "oldest",
      search: undefined,
      page: 1,
      limit: 10,
    });
    expect(await screen.findByRole("link", { name: "To review · 3" }));
    expect(
      await screen.findByRole("link", { name: "Awaiting member details · 1" }),
    ).toHaveAttribute("href", "/withdraw?view=pending&tab=awaiting");
    expect(screen.getByText("Oldest first")).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "All withdrawal requests" }),
    ).toHaveAttribute("href", "/withdraw");
    expect(screen.queryByLabelText("Status")).toBeNull();
  });

  it("Transferred › Crypto excludes the unsettled states and filters crypto", async () => {
    h.search = "view=transferred&tab=crypto";
    renderPage();
    expect(await screen.findByRole("table", { name: "Crypto" }));
    expect(h.getWithdraws).toHaveBeenCalledWith(
      expect.objectContaining({
        excludeStatus:
          "pending,awaiting_payout_details,rejected,returned,expired",
        method: "crypto",
      }),
    );
    expect(await screen.findByRole("link", { name: "Crypto · 2" }));
    expect(screen.getByText("2 requests · Sent: ≈ 1,980.00 THB")).toBeTruthy();
    expect(screen.queryByLabelText("Payout method")).toBeNull();
  });
});

describe("WithdrawPage: the side panel", () => {
  it("Review opens the request; an approver sees the decision", async () => {
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review request from somchai.p",
      }),
    );
    const panel = screen.getByRole("dialog", { name: "Review withdrawal" });
    expect(screen.getByTestId("detail-panel-dock")).toBeTruthy();
    expect(within(panel).getByRole("radio", { name: /^Approve/ }));
    expect(
      within(panel).getByRole("button", { name: "Approve withdrawal" }),
    ).toBeDisabled();
    const row = screen
      .getAllByRole("row")
      .find((r) => r.textContent?.includes("somchai.p"));
    expect(row?.getAttribute("aria-current")).toBe("true");
  });

  it("a viewer sees the request but no decision", async () => {
    h.perms.apiRole = "viewer";
    h.perms.role = "viewer";
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review request from somchai.p",
      }),
    );
    const panel = screen.getByRole("dialog", { name: "Review withdrawal" });
    expect(within(panel).queryByRole("radio")).toBeNull();
    expect(
      within(panel).queryByRole("button", { name: "Approve withdrawal" }),
    ).toBeNull();
    expect(
      within(panel).getByText(
        "Your role can view this request but not decide it.",
      ),
    ).toBeTruthy();
  });

  it("after the API accepts, the panel closes and the page says what happened", async () => {
    h.patch.mockResolvedValue({ data: {} });
    renderPage();
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Review request from somchai.p",
      }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /^Reject/ }));
    fireEvent.change(screen.getByLabelText("Reason for rejection"), {
      target: { value: "Wrong account" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Reject withdrawal" }));
    expect(
      await screen.findByText("Rejected the request from somchai.p."),
    ).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("detail-panel-dock")).toBeNull();
  });
});
