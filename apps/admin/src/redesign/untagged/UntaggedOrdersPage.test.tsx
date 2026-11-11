// @vitest-environment happy-dom
/**
 * Untagged orders (tab 18, #4203): one render check per drawn board.
 */
import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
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

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { address, startAt } from "../testing/addressHistory";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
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

const PATH = "/conversion/untagged";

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
  startAt(PATH);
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
    expect(
      screen.getAllByText("Open brand", { selector: "button" }).length,
    ).toBe(2);
    // #5705 review round 1, L3: the column is named for screen readers, so
    // no header cell is empty; the name is not drawn.
    const header = screen.getByRole("columnheader", { name: "Open brand" });
    expect(header.querySelector(".sr-only")?.textContent).toBe("Open brand");
    for (const cell of screen.getAllByRole("columnheader")) {
      expect(cell.textContent?.trim()).not.toBe("");
    }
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

  it("at 390px > each shop is a card headed by its shop and partner, with the partner, count, week-on-week change and alert as its facts, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Shops" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Shops")).toEqual([
      "Lazada Talent, Involve Asia",
      "Shopee TH, Involve Asia",
    ]);
    const lazada = cardParts(
      cardNamed(container, "Shops", "Lazada Talent, Involve Asia"),
    );
    // No h2 sits between the page's h1 and the list, so the cards are h2.
    expect(lazada.level).toBe(2);
    expect(lazada.status).toBeNull();
    expect(lazada.facts).toEqual([
      "Partner",
      "Untagged orders",
      "Against the week before",
      "Alert",
    ]);
    expect(lazada.fact("Untagged orders").textContent).toBe("6");
    expect(lazada.fact("Against the week before").textContent).toBe(
      "Up 5 on the week before",
    );
    expect(lazada.fact("Alert").textContent).toBe("Over the alert level");
    // The greyed Open brand waits on the server, under More details, named
    // by its column (#5705 review round 1, L3).
    expect(lazada.more).toEqual(["Shop", "Open brand"]);
    expect(lazada.actions).toBeNull();
  });

  it("at 390px > two offers with one shop name and partner, and a shop with no name, still get headings no other card has", async () => {
    stubPhoneWidth(390);
    const row = SAMPLE.rows[0]!;
    api.getUntaggedOrdersWeekly.mockResolvedValue({
      ...SAMPLE,
      rows: [
        row,
        { ...row, offerId: 5031, count: 5 },
        { ...row, offerId: 88, shop: "", count: 1 },
      ],
    });
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Shops" });
    const headings = cardHeadings(container, "Shops");
    expect(headings).toEqual([
      "Lazada Talent, Involve Asia, offer 5030",
      "Lazada Talent, Involve Asia, offer 5031",
      "Offer 88, Involve Asia",
    ]);
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(await screen.findByRole("table", { name: "Shops" })).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Shops" })).toBeNull();
  });

  it("keeps the 1000px least width it had, until the page gets its own fit pass (#5707 review round 1, L2)", async () => {
    stubPhoneWidth(1280);
    renderPage();
    const table = await screen.findByRole("table", { name: "Shops" });
    expect(table.style.minWidth).toBe("1000px");
  });
});

/**
 * The week's shops live in the address (#5707 S13). The week is the view.
 * `open` is an offer id on that week. This report has no page and no Show.
 * A bad `open` is the kit's to strip.
 */
describe("Untagged orders keeps its view in the address (#5707)", () => {
  it("a deep link restores the week and keeps an offer that week lists", async () => {
    startAt(`${PATH}?week=2026-W39&open=5030&kept=1`);
    renderPage();

    expect(await screen.findByText("Week 2026-W39")).toBeTruthy();
    expect(screen.getByText("Lazada Talent")).toBeTruthy();
    expect(screen.queryByText("Shopee TH")).toBeNull();
    expect(screen.getByLabelText("Week")).toHaveValue("2026-W39");
    expect(address()).toBe(`${PATH}?week=2026-W39&open=5030&kept=1`);
  });

  it("choosing a week adds one entry, and Back steps back through the weeks", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Lazada Talent");
    const before = window.history.length;

    await user.selectOptions(screen.getByLabelText("Week"), "2026-W39");

    expect(address()).toBe(`${PATH}?week=2026-W39`);
    expect(window.history.length).toBe(before + 1);
    expect(screen.getByText("Week 2026-W39")).toBeTruthy();
    expect(screen.queryByText("Shopee TH")).toBeNull();

    await user.selectOptions(screen.getByLabelText("Week"), "2026-W40");

    expect(address()).toBe(PATH);
    expect(window.history.length).toBe(before + 2);
    expect(screen.getByText("This week so far")).toBeTruthy();

    act(() => {
      window.history.back();
    });
    expect(address()).toBe(`${PATH}?week=2026-W39`);
    expect(screen.getByText("Week 2026-W39")).toBeTruthy();
    expect(screen.queryByText("Shopee TH")).toBeNull();

    act(() => {
      window.history.back();
    });
    expect(address()).toBe(PATH);
    expect(screen.getByText("Shopee TH")).toBeTruthy();
    expect(screen.getByText("This week so far")).toBeTruthy();
  });

  it("strips a bad open and keeps the week and any other key", async () => {
    startAt(
      `${PATH}?week=2026-W39&open=${encodeURIComponent("alice@example.com")}&kept=1`,
    );
    renderPage();

    expect(await screen.findByText("Week 2026-W39")).toBeTruthy();
    await waitFor(() => {
      expect(address()).toBe(`${PATH}?week=2026-W39&kept=1`);
    });
    expect(screen.getByText("Lazada Talent")).toBeTruthy();
    expect(screen.queryByText("Shopee TH")).toBeNull();
  });

  it("keeps a well-formed open until the report answers, then drops one that week does not list", async () => {
    const missing = "665f0c0ffee0000000000999";
    let resolveReport: (value: UntaggedOrdersReport) => void = () => undefined;
    api.getUntaggedOrdersWeekly.mockReturnValue(
      new Promise<UntaggedOrdersReport>((resolve) => {
        resolveReport = resolve;
      }),
    );
    startAt(`${PATH}?week=2026-W39&open=${missing}&kept=1`);
    renderPage();

    expect(await screen.findByText("Loading untagged orders")).toBeTruthy();
    expect(address()).toBe(`${PATH}?week=2026-W39&open=${missing}&kept=1`);

    await act(async () => {
      resolveReport(SAMPLE);
    });
    await waitFor(() => {
      expect(address()).toBe(`${PATH}?week=2026-W39&kept=1`);
    });
    expect(screen.getByText("Lazada Talent")).toBeTruthy();
    expect(screen.queryByText("Shopee TH")).toBeNull();
  });

  it("an unknown or default week leaves after the report, and any other key stays", async () => {
    startAt(`${PATH}?week=2026-W01&kept=1`);
    renderPage();

    expect(await screen.findByText("Lazada Talent")).toBeTruthy();
    await waitFor(() => {
      expect(address()).toBe(`${PATH}?kept=1`);
    });
    expect(screen.getByText("Shopee TH")).toBeTruthy();
    expect(screen.getByLabelText("Week")).toHaveValue("2026-W40");

    cleanup();
    startAt(`${PATH}?week=2026-W40&open=5030&kept=1`);
    renderPage();

    expect(await screen.findByText("Shopee TH")).toBeTruthy();
    await waitFor(() => {
      expect(address()).toBe(`${PATH}?open=5030&kept=1`);
    });
    expect(screen.getByText("This week so far")).toBeTruthy();
  });
});
