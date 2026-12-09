// @vitest-environment happy-dom
/**
 * Shop orders watch (leftover-pages canvas board 1, #3133 F2): the drawn
 * board, the view in the address, the HQ gate and every read outcome.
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
  ShopOrdersWatchReport,
  ShopOrdersWatchRunDetail,
  ShopOrdersWatchShop,
} from "@/lib/api/shopOrdersWatchApi";

const api = vi.hoisted(() => ({
  getShopOrdersWatchRuns: vi.fn(),
  permissions: { isHq: true },
}));

vi.mock("@/lib/api/shopOrdersWatchApi", () => ({
  getShopOrdersWatchRuns: api.getShopOrdersWatchRuns,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => api.permissions,
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { address, startAt } from "../testing/addressHistory";
import ShopOrdersWatchPage from "./ShopOrdersWatchPage";

function shop(
  name: string,
  verdict: ShopOrdersWatchShop["verdict"],
  offerId: number,
): ShopOrdersWatchShop {
  return {
    partner: "Involve Asia",
    offerId,
    shop: name,
    verdict,
    recentTaps: 1204,
    recentOrders: 9,
    baselineRate: "3.4%",
    recentRate: "0.7%",
    expected: 41.2,
    drop: 0.78,
    // The API's z = (expected - recent) / spread, cut to 2 places: a fall
    // scores above 0 (41.2 expected, 9 came, about 82 orders before).
    z: 4.09,
  };
}

const RUN_02: ShopOrdersWatchRunDetail = {
  day: "2026-12-02",
  // 07:30 in Bangkok.
  ranAt: "2026-12-02T00:30:00.000Z",
  mode: "apply",
  status: "sent",
  tapReadReason: null,
  programmes: 60,
  judged: 3,
  flagged: 1,
  nearMisses: 1,
  period: "24-11-2026 to 30-11-2026",
  shops: [
    shop("Lazada TH", "flagged", 11),
    shop("Shopee TH", "near_miss", 12),
    shop("Agoda", "ok", 13),
  ],
  shopsLeftOut: 0,
};

const RUN_01: ShopOrdersWatchRunDetail = {
  day: "2026-12-01",
  ranAt: "2026-12-01T00:30:00.000Z",
  mode: "dry-run",
  status: "noop",
  tapReadReason: null,
  programmes: 60,
  judged: 1,
  flagged: 0,
  nearMisses: 0,
  period: "23-11-2026 to 29-11-2026",
  shops: [shop("Central Online", "ok", 21)],
  shopsLeftOut: 0,
};

function summary(run: ShopOrdersWatchRunDetail) {
  const { period: _p, shops: _s, shopsLeftOut: _l, ...rest } = run;
  return rest;
}

function report(run: ShopOrdersWatchRunDetail | null): ShopOrdersWatchReport {
  return {
    retentionDays: 90,
    runs: [summary(RUN_02), summary(RUN_01)],
    run,
  };
}

const PATH = "/conversion/shop-orders-watch";

/** The Could not load box's drawn title, for either read. */
const COULD_NOT_LOAD = /^Could not load (the shop orders watch|that run)$/;

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <ShopOrdersWatchPage />
    </QueryClientProvider>,
  );
}

/** What the admin client rejects with: the response itself (`lib/axios/client.ts`). */
function refusal(message: string) {
  return { status: 403, data: { message }, headers: {} };
}

beforeEach(() => {
  api.getShopOrdersWatchRuns
    .mockReset()
    .mockImplementation((day?: string) =>
      Promise.resolve(
        report(
          day === undefined || day === "2026-12-02"
            ? RUN_02
            : day === "2026-12-01"
              ? RUN_01
              : null,
        ),
      ),
    );
  api.permissions.isHq = true;
  startAt(PATH);
});

afterEach(() => {
  cleanup();
});

describe("ShopOrdersWatchPage", () => {
  it("draws the newest run: frames, flagged and near misses, then the runs", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Shop orders watch",
      }),
    ).toBeTruthy();
    expect(await screen.findByText("Latest run")).toBeTruthy();
    expect(screen.getByText("07:30 Bangkok time · On (emails)")).toBeTruthy();
    expect(
      screen.getAllByText("Emailed: 1 shop flagged.").length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByText(
        "Last 7 days: 24/11/2026 to 30/11/2026. Flagged first, then near misses.",
      ),
    ).toBeTruthy();

    // The default view: flagged and near misses only, the OK shop counted.
    expect(screen.getByText("Lazada TH")).toBeTruthy();
    expect(screen.getByText("Shopee TH")).toBeTruthy();
    expect(screen.queryByText("Agoda")).toBeNull();
    expect(
      screen.getByText("1 more judged shop is OK. Choose All to see them."),
    ).toBeTruthy();
    expect(screen.getAllByText("3.4% → 0.7%").length).toBe(2);
    expect(screen.getAllByText("78%").length).toBe(2);
    expect(screen.getAllByText("4.09").length).toBe(2);
    expect(screen.getAllByText("41").length).toBe(2);

    expect(
      screen.getByText(
        "Runs are kept for 90 days. Pick a day to open its run.",
      ),
    ).toBeTruthy();
    const shown = screen.getByRole("button", {
      name: "Open the run of 02/12/2026",
    });
    expect(shown.getAttribute("aria-current")).toBe("true");
    expect(
      screen
        .getByRole("button", { name: "Open the run of 01/12/2026" })
        .getAttribute("aria-current"),
    ).toBeNull();
    expect(api.getShopOrdersWatchRuns).toHaveBeenCalledWith(undefined);
  });

  it("All shows every judged shop and is kept in the address; the default is dropped", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Lazada TH");

    await user.click(screen.getByRole("button", { name: /^All/ }));
    expect(await screen.findByText("Agoda")).toBeTruthy();
    expect(address()).toBe(`${PATH}?show=all`);
    expect(screen.queryByText(/more judged shop is OK/)).toBeNull();

    await user.click(
      screen.getByRole("button", { name: /^Flagged and near misses/ }),
    );
    await waitFor(() => expect(screen.queryByText("Agoda")).toBeNull());
    expect(address()).toBe(PATH);
  });

  it("opens an older run from its day, writes the day, and reads that day", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Lazada TH");

    await user.click(
      screen.getByRole("button", { name: "Open the run of 01/12/2026" }),
    );
    expect(await screen.findByText("Run shown")).toBeTruthy();
    expect(address()).toBe(`${PATH}?day=2026-12-01`);
    expect(api.getShopOrdersWatchRuns).toHaveBeenLastCalledWith("2026-12-01");
    expect(screen.getByText("Dry run")).toBeTruthy();
    // Every shop of that run is OK: the filtered list offers the way out.
    expect(
      await screen.findByText("No flagged shops or near misses"),
    ).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("Central Online")).toBeTruthy();
    expect(address()).toBe(`${PATH}?day=2026-12-01&show=all`);

    // Back to the newest: its day is the default, so the key leaves.
    await user.click(
      screen.getByRole("button", { name: "Open the run of 02/12/2026" }),
    );
    expect(await screen.findByText("Latest run")).toBeTruthy();
    expect(address()).toBe(PATH);
  });

  it("shows loading, never No run, while an older day is read; the mark moves when it lands", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Lazada TH");
    const dayButton = (day: string) =>
      screen.getByRole("button", { name: `Open the run of ${day}` });
    expect(dayButton("02/12/2026").getAttribute("aria-current")).toBe("true");

    let answer: (value: ShopOrdersWatchReport) => void = () => {};
    api.getShopOrdersWatchRuns.mockImplementation(
      () =>
        new Promise<ShopOrdersWatchReport>((resolve) => {
          answer = resolve;
        }),
    );
    await user.click(dayButton("01/12/2026"));
    expect(address()).toBe(`${PATH}?day=2026-12-01`);
    expect(api.getShopOrdersWatchRuns).toHaveBeenLastCalledWith("2026-12-01");

    // The newest report is only kept while 1 Dec is read.
    expect(await screen.findByText("Loading the run")).toBeTruthy();
    expect(screen.queryByText("No run on 01/12/2026")).toBeNull();
    expect(screen.queryByText("Lazada TH")).toBeNull();
    expect(screen.queryByText("Latest run")).toBeNull();
    // Neither day is marked shown until 1 Dec's own read lands.
    expect(dayButton("02/12/2026").getAttribute("aria-current")).toBeNull();
    expect(dayButton("01/12/2026").getAttribute("aria-current")).toBeNull();

    await act(async () => {
      answer(report(RUN_01));
    });
    expect(await screen.findByText("Run shown")).toBeTruthy();
    expect(screen.queryByText("Loading the run")).toBeNull();
    expect(dayButton("01/12/2026").getAttribute("aria-current")).toBe("true");
    expect(dayButton("02/12/2026").getAttribute("aria-current")).toBeNull();
  });

  it("says how many judged shops past the kept 100 are not shown", async () => {
    api.getShopOrdersWatchRuns.mockResolvedValue({
      ...report({ ...RUN_02, shopsLeftOut: 12 }),
    });
    renderPage();
    expect(
      await screen.findByText("12 more judged shops are not shown."),
    ).toBeTruthy();
    cleanup();

    api.getShopOrdersWatchRuns.mockResolvedValue({
      ...report({ ...RUN_02, shopsLeftOut: 1 }),
    });
    renderPage();
    expect(
      await screen.findByText("1 more judged shop is not shown."),
    ).toBeTruthy();
    cleanup();

    api.getShopOrdersWatchRuns.mockResolvedValue(report(RUN_02));
    renderPage();
    await screen.findByText("Lazada TH");
    expect(screen.queryByText(/not shown\.$/)).toBeNull();
  });

  it("reads the day from a copied link, and drops a malformed day and show", async () => {
    startAt(`${PATH}?day=2026-12-01`);
    renderPage();
    expect(await screen.findByText("Run shown")).toBeTruthy();
    expect(api.getShopOrdersWatchRuns).toHaveBeenCalledWith("2026-12-01");
    cleanup();

    startAt(`${PATH}?day=yesterday&show=some`);
    renderPage();
    expect(await screen.findByText("Latest run")).toBeTruthy();
    await waitFor(() => expect(address()).toBe(PATH));
  });

  it("says when the chosen day kept no run, and still lists the runs", async () => {
    startAt(`${PATH}?day=2026-11-01`);
    renderPage();
    expect(await screen.findByText("No run on 01/11/2026")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Open the run of 02/12/2026" }),
    ).toBeTruthy();
  });

  it("marks a run that could not read taps in the warning ink", async () => {
    const broken: ShopOrdersWatchRunDetail = {
      ...RUN_02,
      status: "taps_unreadable",
      tapReadReason: "timeout",
      judged: 0,
      flagged: 0,
      nearMisses: 0,
      shops: [],
    };
    api.getShopOrdersWatchRuns.mockResolvedValue({
      retentionDays: 90,
      runs: [summary(broken)],
      run: broken,
    });
    renderPage();
    expect(await screen.findByText("No judged shops in this run")).toBeTruthy();
    const runs = screen.getByRole("region", { name: "Runs" });
    const line = within(runs).getByText(
      "Tap records could not be read: the read ran out of time.",
    );
    expect(line.className).toContain("text-ggc-warning");
  });

  it("says no run is recorded yet when the watch kept none", async () => {
    api.getShopOrdersWatchRuns.mockResolvedValue({
      retentionDays: 90,
      runs: [],
      run: null,
    });
    renderPage();
    expect(await screen.findByText("No run recorded yet")).toBeTruthy();
    expect(screen.getByText("No runs kept")).toBeTruthy();
  });

  it("tells a country admin it is head office only, without asking the server", async () => {
    api.permissions.isHq = false;
    renderPage();
    expect(
      await screen.findByText(
        "The shop orders watch is for head-office admins only.",
      ),
    ).toBeTruthy();
    expect(api.getShopOrdersWatchRuns).not.toHaveBeenCalled();
  });

  it("shows the server's words on a refusal, with no Try again", async () => {
    api.getShopOrdersWatchRuns.mockRejectedValue(
      refusal("The shop orders watch is for head-office admins only."),
    );
    renderPage();
    const line = await screen.findByRole("alert");
    expect(line.textContent).toContain(
      "The shop orders watch is for head-office admins only.",
    );
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    // Never drawn as the Could not load box (checklist 11).
    expect(screen.queryByText(COULD_NOT_LOAD)).toBeNull();
  });

  it("draws only the refusal when a revisit with a cached report is refused", async () => {
    const client = makeTestQueryClient();
    client.setQueryData(
      ["conversion", "shop-orders-watch", "latest"],
      report(RUN_02),
    );
    api.getShopOrdersWatchRuns
      .mockReset()
      .mockRejectedValue(
        refusal("The shop orders watch is for head-office admins only."),
      );
    render(
      <QueryClientProvider client={client}>
        <ShopOrdersWatchPage />
      </QueryClientProvider>,
    );
    const line = await screen.findByRole("alert");
    expect(line.textContent).toContain(
      "The shop orders watch is for head-office admins only.",
    );
    expect(api.getShopOrdersWatchRuns).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(COULD_NOT_LOAD)).toBeNull();
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    // The cached run, its runs and their day buttons all leave: each day
    // would be refused again.
    expect(screen.queryByText("Lazada TH")).toBeNull();
    expect(screen.queryByRole("region", { name: "Runs" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: /^Open the run of/ }),
    ).toBeNull();
  });

  it("moves focus to the refusal when it removes the cached day button that held it", async () => {
    const client = makeTestQueryClient();
    client.setQueryData(
      ["conversion", "shop-orders-watch", "latest"],
      report(RUN_02),
    );
    let refuse!: (error: unknown) => void;
    api.getShopOrdersWatchRuns.mockReset().mockReturnValue(
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
    );
    render(
      <QueryClientProvider client={client}>
        <ShopOrdersWatchPage />
      </QueryClientProvider>,
    );
    const [day] = await screen.findAllByRole("button", {
      name: /^Open the run of/,
    });
    day.focus();
    expect(document.activeElement).toBe(day);
    await act(async () => {
      refuse(refusal("The shop orders watch is for head-office admins only."));
    });
    const line = await screen.findByRole("alert");
    await waitFor(() => expect(document.activeElement).toBe(line));
  });

  it("takes no focus when the first read is refused", async () => {
    api.getShopOrdersWatchRuns
      .mockReset()
      .mockRejectedValue(
        refusal("The shop orders watch is for head-office admins only."),
      );
    renderPage();
    const line = await screen.findByRole("alert");
    expect(document.activeElement).not.toBe(line);
  });

  it("puts focus on the refusal when Try again comes back refused", async () => {
    const user = userEvent.setup();
    api.getShopOrdersWatchRuns
      .mockReset()
      .mockRejectedValue(new Error("Network Error"));
    // Inside a main panel, as the frame draws the page.
    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <main tabIndex={-1}>
          <ShopOrdersWatchPage />
        </main>
      </QueryClientProvider>,
    );
    const retry = await screen.findByRole("button", { name: /try again/i });
    let refuse: (reason: unknown) => void = () => {};
    api.getShopOrdersWatchRuns.mockClear().mockImplementation(
      () =>
        new Promise<ShopOrdersWatchReport>((_, reject) => {
          refuse = reject;
        }),
    );
    await user.click(retry);
    // While the read runs, the button is gone and focus waits on the main
    // panel, never the body.
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    expect(document.activeElement).toBe(document.querySelector("main"));
    // The refusal arrives later: focus moves on to its words.
    await act(async () => {
      refuse(refusal("The shop orders watch is for head-office admins only."));
    });
    const line = await screen.findByRole("alert");
    expect(line.textContent).toContain(
      "The shop orders watch is for head-office admins only.",
    );
    await waitFor(() => expect(document.activeElement).toBe(line));
    expect(screen.queryByText(COULD_NOT_LOAD)).toBeNull();
    // A refusal is never retried: the one Try again read, and no more.
    expect(api.getShopOrdersWatchRuns).toHaveBeenCalledTimes(1);
  });

  it("offers Try again when the read fails, and reads again", async () => {
    const user = userEvent.setup();
    api.getShopOrdersWatchRuns
      .mockReset()
      .mockRejectedValue(new Error("Network Error"));
    renderPage();
    const retry = await screen.findByRole("button", { name: /try again/i });
    expect(screen.queryByText("Lazada TH")).toBeNull();
    api.getShopOrdersWatchRuns.mockResolvedValue(report(RUN_02));
    await user.click(retry);
    expect(await screen.findByText("Lazada TH")).toBeTruthy();
  });

  it("keeps focus off the body after Try again brings the run back", async () => {
    const user = userEvent.setup();
    api.getShopOrdersWatchRuns
      .mockReset()
      .mockRejectedValue(new Error("Network Error"));
    render(
      <QueryClientProvider client={makeTestQueryClient()}>
        <main tabIndex={-1}>
          <ShopOrdersWatchPage />
        </main>
      </QueryClientProvider>,
    );
    const retry = await screen.findByRole("button", { name: /try again/i });
    let answer: (value: ShopOrdersWatchReport) => void = () => {};
    api.getShopOrdersWatchRuns.mockImplementation(
      () =>
        new Promise<ShopOrdersWatchReport>((resolve) => {
          answer = resolve;
        }),
    );
    await user.click(retry);
    // The box turns back into grey rows and focus waits on the main panel.
    expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
    expect(document.activeElement).toBe(document.querySelector("main"));
    await act(async () => {
      answer(report(RUN_02));
    });
    await screen.findByText("Lazada TH");
    expect(document.activeElement).not.toBe(document.body);
    expect(document.activeElement).toBe(document.querySelector("main"));
  });

  it("keeps an explicit day on a revisit until the runs are read again", async () => {
    const client = makeTestQueryClient();
    // An earlier visit cached 2 Dec while it was still the newest run.
    client.setQueryData(
      ["conversion", "shop-orders-watch", "2026-12-02"],
      report(RUN_02),
    );
    let answer: (value: ShopOrdersWatchReport) => void = () => {};
    api.getShopOrdersWatchRuns.mockReset().mockImplementation(
      () =>
        new Promise<ShopOrdersWatchReport>((resolve) => {
          answer = resolve;
        }),
    );
    startAt(`${PATH}?day=2026-12-02`);
    render(
      <QueryClientProvider client={client}>
        <ShopOrdersWatchPage />
      </QueryClientProvider>,
    );
    await screen.findByText("Lazada TH");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // The cached report alone never decides the day is the newest.
    expect(
      new URL(address(), "http://admin.test").searchParams.get("day"),
    ).toBe("2026-12-02");
    // Since then a 3 Dec run landed, so 2 Dec is an older run: it stays.
    await act(async () => {
      answer({
        ...report(RUN_02),
        runs: [{ ...summary(RUN_02), day: "2026-12-03" }, summary(RUN_02)],
      });
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      new URL(address(), "http://admin.test").searchParams.get("day"),
    ).toBe("2026-12-02");
  });

  it("keeps an explicit day when the revisit's read fails", async () => {
    const client = makeTestQueryClient();
    // The cached 2 Dec report still names 2 Dec as the newest run.
    client.setQueryData(
      ["conversion", "shop-orders-watch", "2026-12-02"],
      report(RUN_02),
    );
    api.getShopOrdersWatchRuns
      .mockReset()
      .mockRejectedValue(new Error("Network Error"));
    startAt(`${PATH}?day=2026-12-02`);
    render(
      <QueryClientProvider client={client}>
        <ShopOrdersWatchPage />
      </QueryClientProvider>,
    );
    await screen.findByText("Lazada TH");
    await waitFor(() =>
      expect(api.getShopOrdersWatchRuns).toHaveBeenCalledTimes(1),
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      client.getQueryState(["conversion", "shop-orders-watch", "2026-12-02"])
        ?.status,
    ).toBe("error");
    expect(
      new URL(address(), "http://admin.test").searchParams.get("day"),
    ).toBe("2026-12-02");
  });

  it("reads again on every visit", async () => {
    const client = makeTestQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <ShopOrdersWatchPage />
      </QueryClientProvider>,
    );
    await screen.findByText("Lazada TH");
    view.unmount();
    render(
      <QueryClientProvider client={client}>
        <ShopOrdersWatchPage />
      </QueryClientProvider>,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(api.getShopOrdersWatchRuns).toHaveBeenCalledTimes(2);
  });
});
