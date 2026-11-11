// @vitest-environment happy-dom
/**
 * Created conversions (tab 21, #4206): one render check per drawn board.
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type { ResponseConversion } from "@/types/api";

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

const api = vi.hoisted(() => ({
  getCreatedConversions: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    getCreatedConversions: api.getCreatedConversions,
  },
}));

// A viewer in Manila (review M1 on #5806): the page's times are on the
// viewer's clock, so its note must name Manila, never Bangkok time.
vi.mock("../viewerClock", () => ({
  readViewerClock: () => ({ zone: "Asia/Manila", offsetMinutes: -480 }),
}));

import { BANGKOK_TIME_NOTE } from "../format";
import { address, startAt } from "../testing/addressHistory";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { chooseShow, findPagerNav, pagerNav } from "../testing/pagerControls";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import { MANILA_NOTE } from "../testing/viewerZone";
import CreatedConversionsPage from "./CreatedConversionsPage";
import { expectTableFit } from "@/redesign/testing/tableFit";

const SAMPLE: ResponseConversion = {
  status: "success",
  message: "ok",
  data: [
    {
      conversion_id: 600100,
      offer_id: 1001,
      offer_name: "Banana IT TH - CPS",
      aff_sub1: "66f1c2a9e4b07d3a1c5e8f20",
      aff_sub2: null,
      aff_sub3: null,
      aff_sub4: null,
      aff_sub5: null,
      adv_sub1: "order",
      adv_sub2: "order_mock_001",
      adv_sub3: "",
      adv_sub4: null,
      adv_sub5: "",
      datetime_conversion: new Date("2026-10-14T10:41:00.000Z"),
      conversion_status: "approved",
      affiliate_remarks: "GoGoQuest rank 1",
      currency: "THB",
      sale_amount: "1500.00",
      payout: "75.00",
      base_payout: "75.00",
      bonus_payout: "0.00",
      merchant_id: 1,
      createdAt: new Date("2026-10-14T10:41:00.000Z"),
      updatedAt: new Date("2026-10-14T10:41:00.000Z"),
    },
    {
      conversion_id: 600101,
      offer_id: 1002,
      offer_name: "Adidas TH - CPS",
      aff_sub1: "66f1c2a9e4b07d3a1c5e8f21",
      aff_sub2: null,
      aff_sub3: null,
      aff_sub4: null,
      aff_sub5: null,
      adv_sub1: "order",
      adv_sub2: "order_mock_002",
      adv_sub3: "",
      adv_sub4: null,
      adv_sub5: "",
      datetime_conversion: new Date("2026-10-13T09:00:00.000Z"),
      conversion_status: "pending",
      affiliate_remarks: "Manual add - campaign",
      currency: "THB",
      sale_amount: "2100.00",
      payout: "84.00",
      base_payout: "84.00",
      bonus_payout: "0.00",
      merchant_id: 2,
      createdAt: new Date("2026-10-13T09:00:00.000Z"),
      updatedAt: new Date("2026-10-13T09:00:00.000Z"),
    },
  ],
  pagination: { page: 1, limit: 10, total: 2, totalPages: 1 },
};

const EMPTY: ResponseConversion = {
  status: "success",
  message: "ok",
  data: [],
  pagination: { page: 1, limit: 10, total: 0, totalPages: 0 },
};

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <CreatedConversionsPage />
    </QueryClientProvider>,
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const MANY: ResponseConversion = {
  ...SAMPLE,
  pagination: { page: 1, limit: 25, total: 120, totalPages: 5 },
};

beforeEach(() => {
  startAt("/conversion?tab=created");
  api.getCreatedConversions.mockReset().mockResolvedValue(SAMPLE);
});

afterEach(() => {
  cleanup();
});

describe("CreatedConversionsPage boards", () => {
  it("1A Created conversions > list with when, shop+id, member, amount, note, status", async () => {
    renderPage();

    expect(
      await screen.findByRole("heading", { name: "Created conversions" }),
    ).toBeTruthy();
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
    expect(screen.getAllByText(MANILA_NOTE)).toHaveLength(1);
    expect(screen.queryByText(BANGKOK_TIME_NOTE)).toBeNull();
    expect(screen.getByText("Adidas TH - CPS")).toBeTruthy();
    expect(screen.getByText("75.00 THB")).toBeTruthy();
    expect(screen.getByText("84.00 THB")).toBeTruthy();
    expect(screen.getByText("GoGoQuest rank 1")).toBeTruthy();
    expect(screen.getByText("Manual add - campaign")).toBeTruthy();
    expect(screen.getByText("Approved")).toBeTruthy();
    expect(screen.getByText("Pending")).toBeTruthy();
    expect(screen.getByText("66f1c2a9e4b07d3a1c5e8f20")).toBeTruthy();
    expect(screen.getByText("1001")).toBeTruthy();
    // Read only — no Add control.
    expect(screen.queryByRole("button", { name: /add/i })).toBeNull();
  });

  it("1A Created conversions > the route sends no username, so each member is the user ID alone with Copy user ID (D3)", async () => {
    renderPage();
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
    expect(screen.getAllByText("66f1c2a9e4b07d3a1c5e8f20")).toHaveLength(1);
    expect(screen.getAllByText("66f1c2a9e4b07d3a1c5e8f21")).toHaveLength(1);
    expect(
      screen.getAllByRole("button", { name: "Copy user ID" }),
    ).toHaveLength(2);
    expect(
      screen.queryByRole("button", { name: /^Copy user ID ./ }),
    ).toBeNull();
  });

  it("1B Nothing yet > empty title", async () => {
    api.getCreatedConversions.mockResolvedValue(EMPTY);
    renderPage();

    expect(await screen.findByText("Nothing created yet")).toBeTruthy();
    expect(screen.getByText(/Adding by hand is switched off/)).toBeTruthy();
  });

  it("1C Loading > status skeleton before the report arrives", async () => {
    let resolveReport: (value: ResponseConversion) => void = () => undefined;
    api.getCreatedConversions.mockReturnValue(
      new Promise<ResponseConversion>((resolve) => {
        resolveReport = resolve;
      }),
    );
    renderPage();

    expect(await screen.findByText("Loading created conversions")).toBeTruthy();
    expect(screen.getByRole("status")).toBeTruthy();

    resolveReport(SAMPLE);
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
  });

  it("1D Could not load > server words and Try again", async () => {
    api.getCreatedConversions.mockRejectedValue({
      response: {
        status: 503,
        data: { message: "Created conversions store is offline." },
      },
    });
    renderPage();

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toMatch(/Created conversions store is offline/);
    expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();

    api.getCreatedConversions.mockResolvedValue(SAMPLE);
    await userEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() =>
      expect(screen.getByText("Banana IT TH - CPS")).toBeTruthy(),
    );
  });

  it("1A Show on page 1 reads page 1 again at the size picked, and from page 2 goes back to page 1 (#5812 review M2)", async () => {
    api.getCreatedConversions.mockResolvedValue({
      ...SAMPLE,
      pagination: { page: 1, limit: 25, total: 120, totalPages: 5 },
    });
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Banana IT TH - CPS");
    expect(api.getCreatedConversions).toHaveBeenLastCalledWith({
      page: 1,
      limit: 25,
    });
    await user.selectOptions(screen.getByLabelText("Show"), "50");
    await waitFor(() =>
      expect(api.getCreatedConversions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 50,
      }),
    );
    await user.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.getCreatedConversions).toHaveBeenLastCalledWith({
        page: 2,
        limit: 50,
      }),
    );
    await user.selectOptions(screen.getByLabelText("Show"), "10");
    await waitFor(() =>
      expect(api.getCreatedConversions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 10,
      }),
    );
  });
});

describe("CreatedConversionsPage: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each conversion is a card headed by its ID, with its status beside the heading and when, shop, member and amount as its facts, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Created conversions" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Created conversions")).toEqual([
      "Created conversion 600100",
      "Created conversion 600101",
    ]);
    const first = cardParts(
      cardNamed(container, "Created conversions", "Created conversion 600100"),
    );
    // No h2 sits between the page's h1 and the list, so the cards are h2.
    expect(first.level).toBe(2);
    expect(first.status?.textContent).toMatch(/\S/);
    expect(first.facts).toEqual(["When", "Shop", "Member", "Amount"]);
    expect(first.more).toEqual(["Note"]);
    // Read only: no card has an action group.
    expect(first.actions).toBeNull();
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Created conversions" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("list", { name: "Created conversions" }),
    ).toBeNull();
  });
});

describe("Created conversions keeps its view in the address (#5707)", () => {
  it("a deep link restores the page and the size, keeps tab, and keeps an open id the list has", async () => {
    startAt("/conversion?tab=created&page=2&size=50&open=600100&kept=1");
    api.getCreatedConversions.mockResolvedValue({
      ...MANY,
      pagination: { page: 2, limit: 50, total: 120, totalPages: 3 },
    });
    renderPage();
    const nav = await findPagerNav("Created conversions pages");
    expect(within(nav).getByLabelText("Show")).toHaveValue("50");
    expect(api.getCreatedConversions).toHaveBeenLastCalledWith({
      page: 2,
      limit: 50,
    });
    expect(address()).toBe(
      "/conversion?tab=created&page=2&size=50&open=600100&kept=1",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Next and Show rewrite this entry, Show 25 is never written, and Show 50 survives a remount", async () => {
    api.getCreatedConversions.mockResolvedValue(MANY);
    renderPage();
    await findPagerNav("Created conversions pages");
    const before = window.history.length;
    fireEvent.click(
      within(pagerNav("Created conversions pages")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() =>
      expect(address()).toBe("/conversion?tab=created&page=2"),
    );
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav("Created conversions pages"), 50);
    await waitFor(() =>
      expect(address()).toBe("/conversion?tab=created&size=50"),
    );
    chooseShow(pagerNav("Created conversions pages"), 25);
    await waitFor(() => expect(address()).toBe("/conversion?tab=created"));
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav("Created conversions pages"), 50);
    await waitFor(() =>
      expect(address()).toBe("/conversion?tab=created&size=50"),
    );
    cleanup();
    renderPage();
    await waitFor(() =>
      expect(api.getCreatedConversions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 50,
      }),
    );
    expect(address()).toBe("/conversion?tab=created&size=50");
  });

  it("drops a size this page would not write, and leaves a bad open and page to the kit", async () => {
    startAt(
      "/conversion?tab=created&size=15&page=0&open=alice%40example.com&kept=1",
    );
    renderPage();
    await waitFor(() =>
      expect(address()).toBe("/conversion?tab=created&kept=1"),
    );
    await waitFor(() =>
      expect(api.getCreatedConversions).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
      }),
    );
  });

  it("keeps a well-formed open until the list answers, then drops one the rows do not have", async () => {
    const pending = deferred<ResponseConversion>();
    api.getCreatedConversions.mockReturnValue(pending.promise);
    startAt("/conversion?tab=created&open=999999&kept=1");
    renderPage();
    expect(address()).toBe("/conversion?tab=created&open=999999&kept=1");
    await act(async () => {
      pending.resolve(SAMPLE);
    });
    await waitFor(() =>
      expect(address()).toBe("/conversion?tab=created&kept=1"),
    );
  });
});

describe("the table fits its frame (#5707 UX review, P1-1 and P2-9)", () => {
  it("pins Shop, Amount is money, and at 1280 it fits with no forced 1000px", async () => {
    renderPage();
    expectTableFit(
      await screen.findByRole("table", { name: "Created conversions" }),
      { pinStart: "Shop", money: ["Amount"], fitsAt1280: true },
    );
  });
});
