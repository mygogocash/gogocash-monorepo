// @vitest-environment happy-dom
/**
 * Untagged orders (tab 18, #4203): one render check per drawn board.
 */
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { UntaggedOrdersReport } from "@/lib/api/untaggedOrdersApi";

const api = vi.hoisted(() => ({
  getUntaggedOrdersWeekly: vi.fn(),
  permissions: { isHq: true },
}));

vi.mock("@/lib/api/untaggedOrdersApi", () => ({
  getUntaggedOrdersWeekly: api.getUntaggedOrdersWeekly,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => api.permissions,
}));

import {
  cardHeadings,
  stubPhoneWidth,
  unstubPhoneWidth,
} from "../ui/phoneWidthTestKit";
import UntaggedOrdersPage from "./UntaggedOrdersPage";

const SAMPLE: UntaggedOrdersReport = {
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
  ],
  rows: [
    {
      week: "2026-W40",
      network: "Involve Asia",
      offerId: 5030,
      shop: "Lazada Talent",
      count: 6,
      previousCount: 1,
      brandPageId: "brand-lazada",
    },
    {
      week: "2026-W40",
      network: "Involve Asia",
      offerId: 7,
      shop: "Shopee TH",
      count: 2,
      previousCount: 3,
      brandPageId: null,
    },
    {
      week: "2026-W39",
      network: "Involve Asia",
      offerId: 5030,
      shop: "Lazada Talent",
      count: 3,
      previousCount: 0,
      brandPageId: "brand-lazada",
    },
  ],
};

const EMPTY_WEEK: UntaggedOrdersReport = {
  threshold: 5,
  alertEnabled: false,
  weeks: [
    {
      week: "2026-W40",
      startsOn: "2026-09-28",
      endsOn: "2026-10-04",
      total: 0,
      inProgress: true,
    },
    {
      week: "2026-W39",
      startsOn: "2026-09-21",
      endsOn: "2026-09-27",
      total: 0,
      inProgress: false,
    },
  ],
  rows: [],
};

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <UntaggedOrdersPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.getUntaggedOrdersWeekly.mockReset().mockResolvedValue(SAMPLE);
  api.permissions.isHq = true;
});

afterEach(() => {
  cleanup();
});

describe("UntaggedOrdersPage boards", () => {
  it("1A Untagged orders > frames, shops, alert facts, Open brand waiting", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Untagged orders" }),
    ).toBeTruthy();
    expect(
      await screen.findByText(
        /Alert level: 5 untagged orders per shop in one week\. Alert email: off\./,
      ),
    ).toBeTruthy();

    expect(screen.getByText("This week so far")).toBeTruthy();
    expect(screen.getByText("Last week")).toBeTruthy();
    expect(screen.getByText("Shops over the alert level")).toBeTruthy();
    expect(screen.getByText("8")).toBeTruthy();
    expect(screen.getByText("3")).toBeTruthy();
    expect(screen.getByText("1")).toBeTruthy();

    expect(screen.getByText("Lazada Talent")).toBeTruthy();
    expect(screen.getByText("Shopee TH")).toBeTruthy();
    expect(screen.getByText("Up 5 on the week before")).toBeTruthy();
    expect(screen.getByText("Down 1 on the week before")).toBeTruthy();
    expect(screen.getByText("Over the alert level")).toBeTruthy();

    expect(screen.getByLabelText("Week")).toBeTruthy();
    expect(screen.getAllByText("Waiting on the server").length).toBe(2);
    expect(screen.getAllByText("Open brand").length).toBe(2);
  });

  it("1B An older week > first frame names the week, shops update", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Lazada Talent");

    await user.selectOptions(screen.getByLabelText("Week"), "2026-W39");

    await waitFor(() => {
      expect(screen.getByText("Week 2026-W39")).toBeTruthy();
    });
    expect(screen.getByText("None the week before")).toBeTruthy();
    expect(screen.queryByText("Shopee TH")).toBeNull();
    expect(screen.getByText("Lazada Talent")).toBeTruthy();
  });

  it("1C None this week > empty title and week picker still shown", async () => {
    api.getUntaggedOrdersWeekly.mockResolvedValue(EMPTY_WEEK);
    renderPage();

    expect(
      await screen.findByText("No untagged orders this week"),
    ).toBeTruthy();
    expect(
      screen.getByText(/Every shop stayed under the alert level for this week/),
    ).toBeTruthy();
    expect(screen.getByLabelText("Week")).toBeTruthy();
    expect(screen.queryByText("Lazada Talent")).toBeNull();
  });

  it("1D Loading > status skeleton before the report arrives", async () => {
    let resolveReport: (value: UntaggedOrdersReport) => void = () => undefined;
    api.getUntaggedOrdersWeekly.mockReturnValue(
      new Promise<UntaggedOrdersReport>((resolve) => {
        resolveReport = resolve;
      }),
    );
    renderPage();

    expect(await screen.findByText("Loading untagged orders")).toBeTruthy();
    expect(screen.getByRole("status")).toBeTruthy();

    resolveReport(SAMPLE);
    expect(await screen.findByText("Lazada Talent")).toBeTruthy();
  });

  it("1E Could not load > server words and Try again", async () => {
    api.getUntaggedOrdersWeekly.mockRejectedValue({
      response: {
        status: 503,
        data: { message: "Untagged orders store is offline." },
      },
    });
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Untagged orders store is offline/);
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();

    api.getUntaggedOrdersWeekly.mockResolvedValue(SAMPLE);
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(screen.getByText("Lazada Talent")).toBeTruthy());
  });

  it("non-HQ > rule notice, no fetch", async () => {
    api.permissions.isHq = false;
    renderPage();

    expect(
      await screen.findByText(
        /Untagged orders are visible to head-office admins only/,
      ),
    ).toBeTruthy();
    expect(api.getUntaggedOrdersWeekly).not.toHaveBeenCalled();
    expect(screen.queryByLabelText("Week")).toBeNull();
  });
});

describe("UntaggedOrdersPage: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each shop is a card headed by its shop and partner, with the count, the week-on-week change and the alert, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Shops" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Shops")).toEqual([
      "Lazada Talent, Involve Asia",
      "Shopee TH, Involve Asia",
    ]);
    expect(screen.getAllByText("Against the week before")).toHaveLength(2);
    expect(screen.getAllByText("Untagged orders").length).toBeGreaterThan(0);
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(await screen.findByRole("table", { name: "Shops" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Shops" })).toBeNull();
  });
});
