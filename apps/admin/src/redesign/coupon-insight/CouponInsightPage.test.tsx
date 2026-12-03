// @vitest-environment happy-dom
/**
 * Coupon insight (leftover-pages canvas board, #4237): the coupon, four
 * totals, the confirmed redemptions paged in the address, and Record a
 * confirmed redemption for Coupon manage.
 */
import React from "react";
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import type {
  CouponInsightRedemption,
  CouponInsightsResponse,
} from "@/lib/api/couponInsightsApi";

const api = vi.hoisted(() => ({
  get: vi.fn(),
  record: vi.fn(),
  perms: {
    apiRole: "support" as string | undefined,
    granted: ["coupon:manage"] as string[],
  },
}));

vi.mock("@/lib/api/couponInsightsApi", () => ({
  getCouponInsights: api.get,
  recordCouponRedemption: api.record,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    apiRole: api.perms.apiRole,
    can: (permission: string) => api.perms.granted.includes(permission),
  }),
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { address, startAt } from "../testing/addressHistory";
import CouponInsightPage from "./CouponInsightPage";

const NOON = new Date(2026, 11, 2, 12, 0).toISOString();

function use(n: number): CouponInsightRedemption {
  return {
    id: `r${n}`,
    referenceId: `lazada-order-${n}`,
    status: "redeemed",
    usedAt: NOON,
  };
}

function answer(
  over: Partial<CouponInsightsResponse["redemptions"]> = {},
): CouponInsightsResponse {
  return {
    coupon: {
      code: "GGC1212",
      discount: 10,
      id: "cp1",
      name: "Lazada 12.12 extra 10%",
      offerName: "Lazada TH",
    },
    metrics: {
      codeCopies: 1137,
      copyRate: 13.5,
      detailViews: 8420,
      usageAmount: 212,
      usageUnit: "redemptions",
    },
    redemptions: {
      data: [use(1), use(2)],
      limit: 25,
      page: 1,
      total: 212,
      totalPages: 9,
      ...over,
    },
  };
}

const PATH = "/coupon/cp1/insight";

function query() {
  return new URL(address(), "http://admin.test").searchParams;
}

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <CouponInsightPage couponId="cp1" />
    </QueryClientProvider>,
  );
}

function httpError(status: number, message: string) {
  return Object.assign(new Error(message), {
    isAxiosError: true,
    response: { status, data: { message }, headers: {} },
  });
}

beforeEach(() => {
  api.get.mockReset().mockResolvedValue(answer());
  api.record.mockReset();
  api.perms.apiRole = "support";
  api.perms.granted = ["coupon:manage"];
  startAt(PATH);
});

afterEach(() => {
  cleanup();
});

describe("CouponInsightPage", () => {
  it("draws the coupon, the four totals as the server sent them, and the uses", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Coupon insight" }),
    ).toBeTruthy();
    await screen.findByText("Lazada 12.12 extra 10%");
    const coupon = document.querySelector<HTMLElement>(
      'section[aria-label="Coupon"]',
    );
    if (!coupon) throw new Error("No coupon section");
    expect(within(coupon).getByText("Lazada TH")).toBeTruthy();
    expect(within(coupon).getByText("Lazada 12.12 extra 10%")).toBeTruthy();
    expect(within(coupon).getByText("GGC1212")).toBeTruthy();
    expect(
      within(coupon).getByRole("button", { name: "Copy coupon code" }),
    ).toBeTruthy();

    expect(screen.getByText("8,420")).toBeTruthy();
    expect(screen.getByText("1,137")).toBeTruthy();
    // A percentage already: never multiplied again.
    expect(screen.getByText("13.5%")).toBeTruthy();
    expect(screen.getByText("212")).toBeTruthy();
    expect(screen.getByText(/No money value is shown/)).toBeTruthy();

    const table = screen.getByRole("table", { name: "Confirmed redemptions" });
    for (const header of ["Reference", "Date", "Status"]) {
      expect(
        within(table).getByRole("columnheader", { name: header }),
      ).toBeTruthy();
    }
    expect(within(table).getByText("lazada-order-1")).toBeTruthy();
    expect(within(table).getAllByText("02/12/2026 · 12:00").length).toBe(2);
    expect(within(table).getAllByText("Confirmed").length).toBe(2);
    expect(
      within(table).getAllByRole("button", { name: "Copy reference" }).length,
    ).toBe(2);
    expect(api.get).toHaveBeenCalledWith("cp1", { limit: 25, page: 1 });
  });

  it("reads the page and size in the address, and a new size goes back to page 1", async () => {
    startAt(`${PATH}?page=3&size=50`);
    renderPage();
    await screen.findByText("lazada-order-1");
    expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 50, page: 3 });
    await userEvent.selectOptions(screen.getByLabelText(/Show/), "10");
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 10, page: 1 }),
    );
    expect(query().get("size")).toBe("10");
    expect(query().get("page")).toBeNull();
  });

  it("reads again on every visit, even with a fresh copy cached", async () => {
    const client = makeTestQueryClient();
    const view = () => (
      <QueryClientProvider client={client}>
        <CouponInsightPage couponId="cp1" />
      </QueryClientProvider>
    );
    const first = render(view());
    await screen.findByText("lazada-order-1");
    first.unmount();
    render(view());
    await waitFor(() => expect(api.get).toHaveBeenCalledTimes(2));
  });

  it("a new size on page 1 reads again at that size", async () => {
    startAt(`${PATH}?size=50`);
    renderPage();
    await screen.findByText("lazada-order-1");
    await userEvent.selectOptions(screen.getByLabelText(/Show/), "10");
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith("cp1", { limit: 10, page: 1 }),
    );
  });

  it("drops a size the page would never write", async () => {
    startAt(`${PATH}?size=7`);
    renderPage();
    await screen.findByText("lazada-order-1");
    await waitFor(() => expect(query().get("size")).toBeNull());
  });

  it("given no uses > the empty state, and no table", async () => {
    api.get.mockResolvedValue(answer({ data: [], total: 0, totalPages: 0 }));
    renderPage();
    expect(
      await screen.findByText("No confirmed redemptions yet"),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("given a refusal > the server's words and no Try again", async () => {
    api.get.mockRejectedValue(httpError(403, "Not your country."));
    renderPage();
    expect(await screen.findByText(/Not your country\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("given a server error > Try again reads again, never the empty state", async () => {
    api.get.mockRejectedValue(httpError(500, "Boom"));
    renderPage();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("No confirmed redemptions yet")).toBeNull();
    api.get.mockResolvedValue(answer());
    await userEvent.click(retry);
    expect(await screen.findByText("lazada-order-1")).toBeTruthy();
  });

  it("given no Coupon manage > no Record form", async () => {
    api.perms.granted = [];
    renderPage();
    await screen.findByText("lazada-order-1");
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("given a Viewer with Coupon manage > still no Record form (the API's support floor)", async () => {
    api.perms.apiRole = "viewer";
    renderPage();
    await screen.findByText("lazada-order-1");
    expect(screen.queryByRole("form")).toBeNull();
  });
});

describe("CouponInsightPage: Record a confirmed redemption", () => {
  async function form() {
    return screen.findByRole("form", {
      name: "Record a confirmed redemption",
    });
  }

  it("refuses a bad reference before sending and focuses it", async () => {
    renderPage();
    const f = await form();
    const field = within(f).getByLabelText("Reference ID");
    await userEvent.type(field, "a b");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    expect(
      within(f).getByText(
        "Use 3 to 128 letters, digits, dots, dashes, underscores or colons.",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(api.record).not.toHaveBeenCalled();
  });

  it("records once, reads again, says what the server did and focuses the message", async () => {
    let resolve!: (value: { recorded: boolean }) => void;
    api.record.mockReturnValue(
      new Promise((res) => {
        resolve = res;
      }),
    );
    startAt(`${PATH}?page=2`);
    renderPage();
    const f = await form();
    await userEvent.type(
      within(f).getByLabelText("Reference ID"),
      " lazada-order-99 ",
    );
    const button = within(f).getByRole("button", {
      name: "Record redemption",
    });
    await userEvent.click(button);
    await userEvent.click(button);
    expect(api.record).toHaveBeenCalledTimes(1);
    const [id, input] = api.record.mock.calls[0] ?? [];
    expect(id).toBe("cp1");
    expect(input.referenceId).toBe("lazada-order-99");
    expect(Number.isNaN(Date.parse(input.occurredAt))).toBe(false);

    const reads = api.get.mock.calls.length;
    await act(async () => {
      resolve({ recorded: true });
    });
    const notice = await within(f).findByText(
      "Redemption lazada-order-99 recorded. Usage went up by one.",
    );
    expect(api.get.mock.calls.length).toBeGreaterThan(reads);
    await waitFor(() =>
      expect(document.activeElement).toBe(notice.closest("[tabindex]")),
    );
    // The new use is newest: the list goes back to page 1.
    await waitFor(() => expect(query().get("page")).toBeNull());
    expect(
      (within(f).getByLabelText("Reference ID") as HTMLInputElement).value,
    ).toBe("");
  });

  it("on page 1, still reads the totals again before saying it worked", async () => {
    api.record.mockResolvedValue({ recorded: true });
    renderPage();
    const f = await form();
    const reads = api.get.mock.calls.length;
    await userEvent.type(within(f).getByLabelText("Reference ID"), "p1-ref");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    await within(f).findByText(
      "Redemption p1-ref recorded. Usage went up by one.",
    );
    expect(api.get.mock.calls.length).toBeGreaterThan(reads);
  });

  it("says plainly when the server already had that reference", async () => {
    api.record.mockResolvedValue({ recorded: false });
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "dup-1");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    expect(
      await within(f).findByText(
        "Redemption dup-1 was already recorded, so usage did not change.",
      ),
    ).toBeTruthy();
  });

  it("given no answer > Try again resends the same reference", async () => {
    api.record
      .mockRejectedValueOnce(httpError(503, "Down"))
      .mockResolvedValueOnce({ recorded: true });
    renderPage();
    const f = await form();
    await userEvent.type(within(f).getByLabelText("Reference ID"), "ref-503");
    await userEvent.click(
      within(f).getByRole("button", { name: "Record redemption" }),
    );
    expect(await within(f).findByRole("alert")).toBeTruthy();
    await userEvent.click(within(f).getByRole("button", { name: "Try again" }));
    await within(f).findByText(
      "Redemption ref-503 recorded. Usage went up by one.",
    );
    expect(api.record).toHaveBeenCalledTimes(2);
    expect(api.record.mock.calls[1]?.[1].referenceId).toBe("ref-503");
  });
});
