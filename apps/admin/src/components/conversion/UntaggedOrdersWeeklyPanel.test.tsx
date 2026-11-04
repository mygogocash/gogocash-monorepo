// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getUntaggedOrdersWeekly: vi.fn() }));
const permissions = vi.hoisted(() => ({ isHq: true }));

vi.mock("@/lib/api/untaggedOrdersApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/untaggedOrdersApi")>()),
  ...api,
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ isHq: permissions.isHq }),
}));

import UntaggedOrdersWeeklyPanel from "./UntaggedOrdersWeeklyPanel";

const report = {
  threshold: 5,
  alertEnabled: false,
  weeks: [
    {
      week: "2026-W40",
      startsOn: "2026-09-28",
      endsOn: "2026-10-04",
      total: 8,
      inProgress: true,
    },
    {
      week: "2026-W39",
      startsOn: "2026-09-21",
      endsOn: "2026-09-27",
      total: 3,
      inProgress: false,
    },
    {
      week: "2026-W38",
      startsOn: "2026-09-14",
      endsOn: "2026-09-20",
      total: 0,
      inProgress: false,
    },
  ],
  rows: [
    {
      week: "2026-W40",
      network: "Involve Asia",
      offerId: 5030,
      shop: "Lazada Talent",
      count: 6,
      previousCount: 1,
    },
    {
      week: "2026-W40",
      network: "Involve Asia",
      offerId: 7,
      shop: "Shopee TH",
      count: 2,
      previousCount: 3,
    },
    {
      week: "2026-W39",
      network: "Involve Asia",
      offerId: 7,
      shop: "Shopee TH",
      count: 3,
      previousCount: 0,
    },
  ],
};

/**
 * #3130 slice C — Conversion management → Untagged orders. Read only: counts
 * per shop per Bangkok ISO week, with the trend against the week before.
 */
describe("UntaggedOrdersWeeklyPanel", () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
    permissions.isHq = true;
  });

  function renderPanel() {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    return render(
      <QueryClientProvider client={client}>
        <UntaggedOrdersWeeklyPanel />
      </QueryClientProvider>,
    );
  }

  it("lists each week with its shops, counts and trend, newest first", async () => {
    api.getUntaggedOrdersWeekly.mockResolvedValue(report);
    renderPanel();

    const table = await screen.findByRole("table");
    const groups = within(table).getAllByRole("rowgroup").slice(1);
    expect(groups).toHaveLength(3);

    const thisWeek = within(groups[0]);
    expect(
      thisWeek.getByText("28/09/2026 – 04/10/2026 (this week so far)"),
    ).toBeTruthy();
    expect(thisWeek.getByText("8 untagged")).toBeTruthy();
    const lazada = thisWeek.getByText("Lazada Talent").closest("tr")!;
    expect(within(lazada).getByText("6")).toBeTruthy();
    expect(within(lazada).getByText("Up 5 on the week before")).toBeTruthy();
    expect(within(lazada).getByText("At or over the alert level")).toBeTruthy();
    const shopee = thisWeek.getByText("Shopee TH").closest("tr")!;
    expect(within(shopee).getByText("Down 1 on the week before")).toBeTruthy();

    const lastWeek = within(groups[1]);
    expect(lastWeek.getByText("None the week before")).toBeTruthy();

    expect(within(groups[2]).getByText("No untagged orders.")).toBeTruthy();
  });

  it("states the alert level and whether the alert email is on", async () => {
    api.getUntaggedOrdersWeekly.mockResolvedValue(report);
    renderPanel();

    expect(
      await screen.findByText(
        /Alert level: 5 untagged orders per shop in one week\. Alert email: off\./,
      ),
    ).toBeTruthy();
  });

  it("links to the unclaimed orders list, because untagged orders held for review are not on Held", async () => {
    api.getUntaggedOrdersWeekly.mockResolvedValue(report);
    renderPanel();

    const link = await screen.findByRole("link", { name: "Unclaimed orders" });
    expect(link.getAttribute("href")).toBe("/conversion/unclaimed");
    expect(screen.queryByRole("link", { name: "Held conversions" })).toBeNull();
  });

  it("shows no order numbers or member ids", async () => {
    api.getUntaggedOrdersWeekly.mockResolvedValue(report);
    const { container } = renderPanel();
    await screen.findByRole("table");

    expect(container.textContent).not.toMatch(
      /conversion id|order number|member id|user_id|aff_sub/i,
    );
  });

  it("tells a country admin the page is head office only, without reading", async () => {
    permissions.isHq = false;
    renderPanel();

    expect(
      await screen.findByText(
        "Untagged orders are visible to head-office admins only.",
      ),
    ).toBeTruthy();
    expect(api.getUntaggedOrdersWeekly).not.toHaveBeenCalled();
  });

  it("shows the API's reason when the read fails", async () => {
    api.getUntaggedOrdersWeekly.mockRejectedValue({
      isAxiosError: true,
      response: { status: 500, data: { message: "Database unavailable" } },
    });
    renderPanel();

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });
});
