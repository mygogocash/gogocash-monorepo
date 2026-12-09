// @vitest-environment happy-dom
/**
 * Test orders (leftover-pages canvas board "Test orders", #3133 B4): the
 * drawn board, the HQ and Editor gates, every read outcome, and both writes
 * (one at a time, re-read before the message, late answers on their own row).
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
import { QueryClientProvider, onlineManager } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { makeQueryClient } from "@/lib/query/queryClient";
import type { TrackingTestOrder } from "@/lib/api/trackingTestOrdersApi";

const api = vi.hoisted(() => ({
  list: vi.fn(),
  record: vi.fn(),
  update: vi.fn(),
  permissions: { isHq: true, apiRole: "support" as string | undefined },
}));

vi.mock("@/lib/api/trackingTestOrdersApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/trackingTestOrdersApi")>()),
  listTrackingTestOrders: api.list,
  recordTrackingTestOrder: api.record,
  updateTrackingTestOrderResult: api.update,
  // Tests hand `api.list` the rows; the page reads them with the sent count.
  readTrackingTestOrders: async () => {
    const answer: unknown = await api.list();
    return Array.isArray(answer)
      ? { rows: answer, sent: answer.length }
      : answer;
  },
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => api.permissions,
}));

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

import { address, lagAddress, startAt } from "../testing/addressHistory";
import TestOrdersPage from "./TestOrdersPage";
import { settleWrites } from "./testOrdersUnsettled";

// Local noon: the same day and time on every clock the tests run on.
const NOON_03 = new Date(2026, 11, 3, 12, 0).toISOString();
const NOON_01 = new Date(2026, 11, 1, 12, 0).toISOString();

function order(over: Partial<TrackingTestOrder>): TrackingTestOrder {
  return {
    id: "t1",
    testedAt: NOON_03,
    platform: "android",
    appVersion: "1.0.12 (49)",
    device: "Pixel 8",
    shopName: "Lazada TH",
    offerId: 1452,
    orderNumber: "LZ-88210457",
    result: "waiting",
    conversionId: null,
    note: "Monday run",
    recordedBy: "ploy.k",
    resultUpdatedAt: null,
    resultUpdatedBy: null,
    ...over,
  };
}

const LAZADA = order({});
const SHOPEE = order({
  id: "t2",
  platform: "ios",
  device: "iPhone 15",
  shopName: "Shopee TH",
  offerId: 1201,
  orderNumber: null,
  note: null,
  result: "tracked",
  conversionId: "90512233",
  recordedBy: "admin.ad",
});
const AGODA = order({
  id: "t3",
  testedAt: NOON_01,
  device: null,
  shopName: "Agoda",
  offerId: null,
  orderNumber: "AG-551930",
  note: null,
  result: "not_tracked",
});

const PATH = "/conversion/test-orders";

function openParam() {
  return new URL(address(), "http://admin.test").searchParams.get("open");
}

/**
 * The app's own client, retries and all, with only the wait between retries
 * zeroed: a failed read is tested as the admin sees it (#7481 review).
 */
function appClient() {
  const client = makeQueryClient();
  client.setDefaultOptions({
    queries: { ...client.getDefaultOptions().queries, retryDelay: 0 },
  });
  return client;
}

function renderPage() {
  return render(
    <QueryClientProvider client={appClient()}>
      <TestOrdersPage />
    </QueryClientProvider>,
  );
}

/** What the admin client rejects with: the response itself (`lib/axios/client.ts`). */
function httpError(status: number, message: string) {
  return { status, data: { message }, headers: {} };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

beforeEach(() => {
  api.list.mockReset().mockResolvedValue([LAZADA, SHOPEE, AGODA]);
  api.record.mockReset();
  api.update.mockReset();
  api.permissions.isHq = true;
  api.permissions.apiRole = "support";
  startAt(PATH);
});

afterEach(() => {
  cleanup();
  // The no-clear-answer lock outlives the page on purpose; tests start clean.
  settleWrites();
});

async function logRow(shop: string) {
  const table = await screen.findByRole("table", { name: "Test orders" });
  const cell = within(table).getByText(shop);
  const row = cell.closest('[role="row"]');
  if (!(row instanceof HTMLElement)) throw new Error(`No row for ${shop}`);
  return row;
}

describe("TestOrdersPage: the board", () => {
  it("draws the totals, the form and the log with formal labels and pills", async () => {
    renderPage();
    expect(
      await screen.findByRole("heading", { level: 1, name: "Test orders" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("form", { name: "Record a test order" }),
    ).toBeTruthy();
    // Totals count every row the server sent, in their own scope.
    expect(screen.getAllByText("In all 3 logged test orders.").length).toBe(3);

    const table = screen.getByRole("table", { name: "Test orders" });
    for (const header of [
      "Date",
      "Shop",
      "Phone",
      "App version",
      "Order number",
      "Result",
      "Recorded by",
      "Actions",
    ]) {
      expect(
        within(table).getByRole("columnheader", { name: header }),
      ).toBeTruthy();
    }
    const lazada = await logRow("Lazada TH");
    expect(within(lazada).getByText("03/12/2026 · 12:00")).toBeTruthy();
    expect(within(lazada).getByText("Offer 1452 · Monday run")).toBeTruthy();
    expect(within(lazada).getByText("Android · Pixel 8")).toBeTruthy();
    expect(within(lazada).getByText("Waiting")).toBeTruthy();

    const shopee = await logRow("Shopee TH");
    expect(within(shopee).getByText("iPhone · iPhone 15")).toBeTruthy();
    const link = within(shopee).getByRole("link", {
      name: "Partner record 90512233",
    });
    expect(link.getAttribute("href")).toContain("90512233");

    const agoda = await logRow("Agoda");
    expect(within(agoda).getByText("Not tracked")).toBeTruthy();
    expect(within(agoda).getByText("Android")).toBeTruthy();
    expect(screen.getByText("· 3 logged")).toBeTruthy();
  });

  it("counts each result in its own frame", async () => {
    api.list.mockResolvedValue([
      LAZADA,
      order({ id: "w2", shopName: "Big C" }),
      SHOPEE,
      AGODA,
    ]);
    renderPage();
    await screen.findByText("Big C");
    const frame = (label: string) => {
      const term = screen
        .getAllByText(label)
        .find((el) => el.closest("table") === null);
      return term?.closest("div")?.parentElement?.textContent ?? "";
    };
    expect(frame("No result set yet")).toContain("2");
    expect(frame("The order showed in the app")).toContain("1");
    expect(frame("The order never came")).toContain("1");
  });

  it("given no test orders > the empty state, and no table", async () => {
    api.list.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText("No test orders yet")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });
});

describe("TestOrdersPage: gates and reads", () => {
  it("given an admin outside head office > the rule, and no request", async () => {
    api.permissions.isHq = false;
    renderPage();
    expect(
      await screen.findByText(
        "The test-order log is for head-office admins only.",
      ),
    ).toBeTruthy();
    expect(api.list).not.toHaveBeenCalled();
    expect(screen.queryByRole("form")).toBeNull();
  });

  it("given a Viewer > the log and View, no form, and no Save in the panel", async () => {
    api.permissions.apiRole = "viewer";
    renderPage();
    const row = await logRow("Lazada TH");
    expect(screen.queryByRole("form")).toBeNull();
    expect(screen.getByText(/Viewers see the log only\./)).toBeTruthy();
    expect(
      within(row).queryByRole("button", { name: /Set result/ }),
    ).toBeNull();
    await userEvent.click(within(row).getByRole("button", { name: /^View/ }));
    const panel = await screen.findByRole("dialog", { name: /Lazada TH/ });
    expect(
      within(panel).queryByRole("button", { name: "Save result" }),
    ).toBeNull();
    expect(
      within(panel).getByText(
        "Setting a result needs the Editor role (support) or higher.",
      ),
    ).toBeTruthy();
  });

  it("given a refusal > the server's words, and no Try again", async () => {
    api.list.mockRejectedValue(httpError(403, "Head office only."));
    renderPage();
    expect(await screen.findByText(/Head office only\./)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByText("No test orders yet")).toBeNull();
    // A refusal is never retried.
    expect(api.list).toHaveBeenCalledTimes(1);
  });

  it("given a server error > Could not load with Try again, which reads again", async () => {
    api.list.mockRejectedValue(httpError(500, "Boom"));
    renderPage();
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(screen.queryByText("No test orders yet")).toBeNull();
    api.list.mockResolvedValue([LAZADA]);
    await userEvent.click(retry);
    expect(await logRow("Lazada TH")).toBeTruthy();
  });

  it("reads the log again on every visit, even with a fresh copy cached", async () => {
    const client = appClient();
    const view = () => (
      <QueryClientProvider client={client}>
        <TestOrdersPage />
      </QueryClientProvider>
    );
    const first = render(view());
    await logRow("Lazada TH");
    first.unmount();
    expect(api.list).toHaveBeenCalledTimes(1);
    render(view());
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  });

  it("given an open id the list lacks > drops it from the address", async () => {
    startAt(`${PATH}?open=gone1`);
    renderPage();
    await logRow("Lazada TH");
    await waitFor(() => expect(openParam()).toBeNull());
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("TestOrdersPage: Record a test order", () => {
  async function fillRequired() {
    const form = await screen.findByRole("form", {
      name: "Record a test order",
    });
    await userEvent.type(
      within(form).getByLabelText("App version"),
      "1.0.13 (50)",
    );
    await userEvent.type(within(form).getByLabelText("Shop"), "Big C");
    return form;
  }

  it("given a bad app version > says why on the field, focuses it, sends nothing", async () => {
    renderPage();
    const form = await screen.findByRole("form", {
      name: "Record a test order",
    });
    await userEvent.type(within(form).getByLabelText("App version"), "?bad");
    await userEvent.type(within(form).getByLabelText("Shop"), "Big C");
    await userEvent.click(
      within(form).getByRole("button", { name: "Save test order" }),
    );
    expect(
      screen.getByText(
        "Enter the app version as the app shows it, like 1.0.12 (49).",
      ),
    ).toBeTruthy();
    expect(document.activeElement).toBe(
      within(form).getByLabelText("App version"),
    );
    expect(api.record).not.toHaveBeenCalled();
  });

  it("given an offer id with letters > refuses it before sending", async () => {
    renderPage();
    const form = await fillRequired();
    await userEvent.type(within(form).getByLabelText(/Offer id/), "12a");
    await userEvent.click(
      within(form).getByRole("button", { name: "Save test order" }),
    );
    expect(screen.getByText("The offer id is a whole number.")).toBeTruthy();
    expect(api.record).not.toHaveBeenCalled();
  });

  it("saves once on a double click, reads the log again, then says so and empties the form", async () => {
    const saved = deferred<TrackingTestOrder>();
    api.record.mockReturnValue(saved.promise);
    renderPage();
    const form = await fillRequired();
    await userEvent.type(within(form).getByLabelText(/Offer id/), "77");
    const button = within(form).getByRole("button", {
      name: "Save test order",
    });
    await userEvent.click(button);
    await userEvent.click(button);
    expect(api.record).toHaveBeenCalledTimes(1);
    const input = api.record.mock.calls[0]?.[0];
    expect(input).toMatchObject({
      platform: "android",
      appVersion: "1.0.13 (50)",
      shopName: "Big C",
      offerId: 77,
    });
    expect(Number.isNaN(Date.parse(input.testedAt))).toBe(false);

    const listCalls = api.list.mock.calls.length;
    api.list.mockResolvedValue([
      order({ id: "new1", shopName: "Big C" }),
      LAZADA,
    ]);
    await act(async () => {
      saved.resolve(order({ id: "new1", shopName: "Big C" }));
    });
    const notice = await screen.findByText(
      "Test order at Big C saved as Waiting. It is in the activity log.",
    );
    expect(api.list.mock.calls.length).toBeGreaterThan(listCalls);
    await waitFor(() =>
      expect(document.activeElement).toBe(notice.closest("[tabindex]")),
    );
    expect(
      (within(form).getByLabelText("Shop") as HTMLInputElement).value,
    ).toBe("");
  });

  it("given a server error > the error line, nothing claimed, the draft kept", async () => {
    api.record.mockRejectedValue(httpError(500, "Database down"));
    renderPage();
    const form = await fillRequired();
    await userEvent.click(
      within(form).getByRole("button", { name: "Save test order" }),
    );
    expect(await within(form).findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/It is in the activity log\./)).toBeNull();
    expect(
      (within(form).getByLabelText("Shop") as HTMLInputElement).value,
    ).toBe("Big C");
    expect(document.activeElement).not.toBe(document.body);
  });

  it("given no clear answer > writes stay off, across a revisit, until the log is read again", async () => {
    api.record.mockRejectedValue(httpError(502, "Bad gateway"));
    const client = appClient();
    const view = render(
      <QueryClientProvider client={client}>
        <TestOrdersPage />
      </QueryClientProvider>,
    );
    const form = await fillRequired();
    const save = () =>
      within(
        screen.getByRole("form", { name: "Record a test order" }),
      ).getByRole("button", { name: "Save test order" }) as HTMLButtonElement;
    await userEvent.click(save());
    expect(await within(form).findByRole("alert")).toBeTruthy();
    // It may have been saved: a second press could add the order twice.
    expect(save().disabled).toBe(true);
    await userEvent.click(save());
    expect(api.record).toHaveBeenCalledTimes(1);

    // Leaving and coming back does not unlock it.
    view.unmount();
    render(
      <QueryClientProvider client={client}>
        <TestOrdersPage />
      </QueryClientProvider>,
    );
    const again = await screen.findByRole("button", {
      name: "Read the log again",
    });
    await screen.findByRole("table", { name: "Test orders" });
    expect(save().disabled).toBe(true);

    // A read that keeps failing, retries included, keeps it locked.
    api.list.mockRejectedValue(httpError(503, "Down"));
    const before = api.list.mock.calls.length;
    await userEvent.click(again);
    await screen.findByRole("button", { name: "Try again" });
    expect(api.list.mock.calls.length).toBeGreaterThan(before + 1);
    expect(save().disabled).toBe(true);
    // A good read unlocks.
    api.list.mockResolvedValue([LAZADA, SHOPEE, AGODA]);
    const calls = api.list.mock.calls.length;
    await userEvent.click(
      screen.getByRole("button", { name: "Read the log again" }),
    );
    await waitFor(() => expect(save().disabled).toBe(false));
    expect(api.list.mock.calls.length).toBeGreaterThan(calls);
    expect(
      screen.queryByRole("button", { name: "Read the log again" }),
    ).toBeNull();
    // It says to look for the order before saving it again, and takes focus.
    const words = screen.getByText(/Look for your order in it/);
    expect(document.activeElement).toBe(words.closest("[tabindex]"));
  });

  it("given no clear answer, then Read the log again offline > writes stay off: a held read is no answer", async () => {
    api.record.mockRejectedValue(new Error("timeout of 30000ms exceeded"));
    renderPage();
    const form = await fillRequired();
    const save = () =>
      within(
        screen.getByRole("form", { name: "Record a test order" }),
      ).getByRole("button", { name: "Save test order" }) as HTMLButtonElement;
    await userEvent.click(save());
    const again = await screen.findByRole("button", {
      name: "Read the log again",
    });
    expect(within(form).getByRole("alert")).toBeTruthy();
    onlineManager.setOnline(false);
    try {
      await userEvent.click(again);
      const words = await screen.findByText(/The log could not be read/);
      expect(document.activeElement).toBe(words.closest("[tabindex]"));
      expect(save().disabled).toBe(true);
      expect(
        screen.getByRole("button", { name: "Read the log again" }),
      ).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("given no clear answer while the first read is still out > that read cannot unlock writes", async () => {
    // The page's first read of the log has not come back yet.
    const first = deferred<TrackingTestOrder[]>();
    api.list.mockReturnValueOnce(first.promise);
    api.record.mockRejectedValue(new Error("timeout of 30000ms exceeded"));
    renderPage();
    const form = await fillRequired();
    const save = () =>
      within(
        screen.getByRole("form", { name: "Record a test order" }),
      ).getByRole("button", { name: "Save test order" }) as HTMLButtonElement;
    await userEvent.click(save());
    const again = await screen.findByRole("button", {
      name: "Read the log again",
    });
    expect(within(form).getByRole("alert")).toBeTruthy();
    const fresh = deferred<TrackingTestOrder[]>();
    api.list.mockReturnValueOnce(fresh.promise);
    await userEvent.click(again);
    // The read sent before the save answers: it may not hold the order.
    await act(async () => {
      first.resolve([LAZADA]);
    });
    expect(save().disabled).toBe(true);
    expect(api.list).toHaveBeenCalledTimes(2);
    // Only the read sent after it settles the writes.
    await act(async () => {
      fresh.resolve([LAZADA, SHOPEE, AGODA]);
    });
    await waitFor(() => expect(save().disabled).toBe(false));
  });

  it("given no clear answer > both recovery lines are announced", async () => {
    api.record.mockRejectedValue(new Error("timeout of 30000ms exceeded"));
    renderPage();
    const form = await fillRequired();
    // A live region inserted together with its words may not be announced:
    // both regions must already be on the page before the save answers.
    const before = screen.getAllByRole("status");
    await userEvent.click(
      within(form).getByRole("button", { name: "Save test order" }),
    );
    const again = await screen.findByRole("button", {
      name: "Read the log again",
    });
    const unsettled = screen
      .getByText(/Writes stay off until the log is read again/)
      .closest("[role='status']");
    expect(before).toContain(unsettled);
    expect(again.closest("[role='status']")).toBeNull();
    await userEvent.click(again);
    const words = await screen.findByText(/Look for your order in it/);
    expect(before).toContain(words.closest("[role='status']"));
  });

  it("given a panel opened while the log is read again > the result does not take its focus", async () => {
    api.record.mockRejectedValue(new Error("timeout of 30000ms exceeded"));
    renderPage();
    const form = await fillRequired();
    await userEvent.click(
      within(form).getByRole("button", { name: "Save test order" }),
    );
    const again = await screen.findByRole("button", {
      name: "Read the log again",
    });
    const reread = deferred<TrackingTestOrder[]>();
    api.list.mockReturnValueOnce(reread.promise);
    await userEvent.click(again);
    const row = await logRow("Lazada TH");
    await userEvent.click(
      within(row).getByRole("button", { name: /^Set result/ }),
    );
    const panel = await screen.findByRole("dialog", { name: /Lazada TH/ });
    await waitFor(() =>
      expect(panel.contains(document.activeElement)).toBe(true),
    );
    await act(async () => {
      reread.resolve([LAZADA, SHOPEE, AGODA]);
    });
    await screen.findByText(/Look for your order in it/);
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it("given a refusal > nothing was saved, so writes stay on", async () => {
    api.record.mockRejectedValue(httpError(403, "Head office only."));
    renderPage();
    const form = await fillRequired();
    const save = within(form).getByRole("button", {
      name: "Save test order",
    }) as HTMLButtonElement;
    await userEvent.click(save);
    expect(await within(form).findByText(/Head office only\./)).toBeTruthy();
    expect(save.disabled).toBe(false);
    expect(
      screen.queryByRole("button", { name: "Read the log again" }),
    ).toBeNull();
  });
});

describe("TestOrdersPage: Set result", () => {
  async function openPanel(shop: string) {
    const row = await logRow(shop);
    await userEvent.click(
      within(row).getByRole("button", { name: /^Set result/ }),
    );
    return screen.findByRole("dialog", { name: new RegExp(shop) });
  }

  it("opens the panel from the row, in the address, with the details", async () => {
    renderPage();
    const panel = await openPanel("Lazada TH");
    expect(openParam()).toBe("t1");
    expect(within(panel).getByText("Android · Pixel 8")).toBeTruthy();
    expect(within(panel).getByText("ploy.k")).toBeTruthy();
    expect(within(panel).getByText("Not set yet")).toBeTruthy();
    // Nothing changed yet: Save is off.
    expect(
      (
        within(panel).getByRole("button", {
          name: "Save result",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("saves the result with the partner record id, re-reads, says so and closes", async () => {
    api.update.mockResolvedValue(
      order({ result: "tracked", conversionId: "123456" }),
    );
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.type(
      within(panel).getByLabelText(/Partner record id/),
      "123456",
    );
    const listCalls = api.list.mock.calls.length;
    await userEvent.click(
      within(panel).getByRole("button", { name: "Save result" }),
    );
    expect(api.update).toHaveBeenCalledWith("t1", {
      result: "tracked",
      conversionId: "123456",
    });
    expect(
      await screen.findByText(
        "Lazada TH: result saved as Tracked. Linked to partner record 123456. It is in the activity log.",
      ),
    ).toBeTruthy();
    expect(api.list.mock.calls.length).toBeGreaterThan(listCalls);
    await waitFor(() => expect(openParam()).toBeNull());
    expect(document.activeElement).not.toBe(document.body);
  });

  it("given a cleared partner record id > sends null to remove the link", async () => {
    api.update.mockResolvedValue(order({ id: "t2", shopName: "Shopee TH" }));
    renderPage();
    const panel = await openPanel("Shopee TH");
    await userEvent.clear(within(panel).getByLabelText(/Partner record id/));
    await userEvent.click(
      within(panel).getByRole("button", { name: "Save result" }),
    );
    expect(api.update).toHaveBeenCalledWith("t2", {
      result: "tracked",
      conversionId: null,
    });
  });

  it("given a result change only > keeps the link (no partner record key)", async () => {
    api.update.mockResolvedValue(order({ id: "t2", result: "not_tracked" }));
    renderPage();
    const panel = await openPanel("Shopee TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "not_tracked",
    );
    await userEvent.click(
      within(panel).getByRole("button", { name: "Save result" }),
    );
    expect(api.update).toHaveBeenCalledWith("t2", { result: "not_tracked" });
  });

  it("given a partner record id with letters > says why and sends nothing", async () => {
    renderPage();
    const panel = await openPanel("Lazada TH");
    const field = within(panel).getByLabelText(/Partner record id/);
    await userEvent.type(field, "12ab");
    await userEvent.click(
      within(panel).getByRole("button", { name: "Save result" }),
    );
    expect(
      within(panel).getByText("The partner record id is 1 to 16 digits."),
    ).toBeTruthy();
    expect(document.activeElement).toBe(field);
    expect(api.update).not.toHaveBeenCalled();
  });

  it("given a late answer for A after B was opened > B stays open and untouched", async () => {
    const late = deferred<TrackingTestOrder>();
    api.update.mockReturnValue(late.promise);
    renderPage();
    const panelA = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panelA).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.click(
      within(panelA).getByRole("button", { name: "Save result" }),
    );
    const panelB = await openPanel("Agoda");
    expect(openParam()).toBe("t3");
    // A write is running: B's controls wait.
    expect(
      (within(panelB).getByLabelText("Result") as HTMLSelectElement).disabled,
    ).toBe(true);
    await act(async () => {
      late.resolve(order({ result: "tracked" }));
    });
    await screen.findByText(/Lazada TH: result saved as Tracked\./);
    expect(openParam()).toBe("t3");
    const stillB = screen.getByRole("dialog", { name: /Agoda/ });
    expect(
      (within(stillB).getByLabelText("Result") as HTMLSelectElement).value,
    ).toBe("not_tracked");
    // A's message is read out, but focus stays in B.
    expect(stillB.contains(document.activeElement)).toBe(true);
  });

  it("given A closed and opened again while its save ran > the new panel stays open", async () => {
    const late = deferred<TrackingTestOrder>();
    api.update.mockReturnValue(late.promise);
    renderPage();
    const first = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(first).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.click(
      within(first).getByRole("button", { name: "Save result" }),
    );
    await userEvent.keyboard("{Escape}");
    await waitFor(() => expect(openParam()).toBeNull());
    const again = await openPanel("Lazada TH");
    expect(openParam()).toBe("t1");
    again.focus();
    await act(async () => {
      late.resolve(order({ result: "tracked" }));
    });
    await screen.findByText(/Lazada TH: result saved as Tracked\./);
    // The save's own panel is gone; the one opened since is not closed.
    expect(openParam()).toBe("t1");
    const still = screen.getByRole("dialog", { name: /Lazada TH/ });
    expect(still.contains(document.activeElement)).toBe(true);
  });

  it("given the order changed under an untouched panel > the panel follows it", async () => {
    const client = appClient();
    render(
      <QueryClientProvider client={client}>
        <TestOrdersPage />
      </QueryClientProvider>,
    );
    const panel = await openPanel("Lazada TH");
    api.list.mockResolvedValue([
      order({ result: "tracked", conversionId: "90512233" }),
      SHOPEE,
      AGODA,
    ]);
    await act(async () => {
      await client.invalidateQueries();
    });
    await waitFor(() =>
      expect(
        (within(panel).getByLabelText(/Partner record id/) as HTMLInputElement)
          .value,
      ).toBe("90512233"),
    );
    expect(
      (within(panel).getByLabelText("Result") as HTMLSelectElement).value,
    ).toBe("tracked");
    expect(
      (
        within(panel).getByRole("button", {
          name: "Save result",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("given the order changed under an edit > no save until the admin starts from the latest, and the new link is kept", async () => {
    api.update.mockResolvedValue(
      order({ result: "not_tracked", conversionId: "90512233" }),
    );
    const client = appClient();
    render(
      <QueryClientProvider client={client}>
        <TestOrdersPage />
      </QueryClientProvider>,
    );
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "not_tracked",
    );
    // Another admin links the order meanwhile.
    api.list.mockResolvedValue([
      order({ conversionId: "90512233" }),
      SHOPEE,
      AGODA,
    ]);
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(
      await within(panel).findByText(
        /This order changed while you were editing/,
      ),
    ).toBeTruthy();
    const save = within(panel).getByRole("button", {
      name: "Save result",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await userEvent.click(
      within(panel).getByRole("button", {
        name: "Start again from the latest",
      }),
    );
    expect(
      (within(panel).getByLabelText(/Partner record id/) as HTMLInputElement)
        .value,
    ).toBe("90512233");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "not_tracked",
    );
    await userEvent.click(save);
    // The untouched link is left out, so the other admin's link stays.
    expect(api.update).toHaveBeenCalledWith("t1", { result: "not_tracked" });
  });

  it("while a result save runs > Save test order waits too (one write at a time)", async () => {
    const late = deferred<TrackingTestOrder>();
    api.update.mockReturnValue(late.promise);
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.click(
      within(panel).getByRole("button", { name: "Save result" }),
    );
    const form = screen.getByRole("form", { name: "Record a test order" });
    const save = within(form).getByRole("button", {
      name: "Save test order",
    }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    await act(async () => {
      late.resolve(order({ result: "tracked" }));
    });
    await waitFor(() => expect(save.disabled).toBe(false));
  });

  it("given a refusal > the server's words in the panel, the panel stays", async () => {
    api.update.mockRejectedValue(httpError(403, "Head office only."));
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.click(
      within(panel).getByRole("button", { name: "Save result" }),
    );
    expect(await within(panel).findByText(/Head office only\./)).toBeTruthy();
    expect(openParam()).toBe("t1");
    expect(screen.queryByText(/result saved as/)).toBeNull();
  });
});

describe("TestOrdersPage: round 2 review guards", () => {
  async function openPanel(shop: string) {
    const row = await logRow(shop);
    await userEvent.click(
      within(row).getByRole("button", { name: /^Set result/ }),
    );
    return screen.findByRole("dialog", { name: new RegExp(shop) });
  }

  function recordSave() {
    return within(
      screen.getByRole("form", { name: "Record a test order" }),
    ).getByRole("button", { name: "Save test order" }) as HTMLButtonElement;
  }

  function resultSave(panel: HTMLElement) {
    return within(panel).getByRole("button", {
      name: /^(Save result|Saving…)$/,
    }) as HTMLButtonElement;
  }

  async function fillRequired() {
    const form = await screen.findByRole("form", {
      name: "Record a test order",
    });
    await userEvent.type(
      within(form).getByLabelText("App version"),
      "1.0.13 (50)",
    );
    await userEvent.type(within(form).getByLabelText("Shop"), "Big C");
    return form;
  }

  it("given its own save read back before the panel closes > no changed-under-you alert", async () => {
    const saved = order({ result: "tracked" });
    api.update.mockResolvedValue(saved);
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    // The re-read brings the admin's own result, while Next still applies
    // the close in a transition: the panel renders once with the new row.
    // Watch every render for the alert, however briefly it shows.
    let alerted = false;
    const watch = new MutationObserver(() => {
      if (
        /This order changed while you were editing/.test(
          document.body.textContent ?? "",
        )
      ) {
        alerted = true;
      }
    });
    watch.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    api.list.mockResolvedValue([saved, SHOPEE, AGODA]);
    lagAddress();
    try {
      await userEvent.click(resultSave(panel));
      await screen.findByText(/^Lazada TH: result saved as Tracked\./);
      await waitFor(() => expect(openParam()).toBeNull());
    } finally {
      watch.disconnect();
    }
    expect(alerted).toBe(false);
  });

  it("given a result save with no clear answer > every write stays off until the log is read again", async () => {
    api.update.mockRejectedValue(httpError(502, "Bad gateway"));
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.click(resultSave(panel));
    expect(await within(panel).findByRole("alert")).toBeTruthy();
    expect(resultSave(panel).disabled).toBe(true);
    await userEvent.click(resultSave(panel));
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(recordSave().disabled).toBe(true);

    await userEvent.click(
      screen.getByRole("button", { name: "Read the log again" }),
    );
    // The words name each field a result save changes, not a new order, and
    // never claim the save landed.
    const words = await screen.findByText(
      /check each field you changed on that order: the result and the partner record ID/,
    );
    expect(words.textContent).not.toMatch(/it was saved/);
    expect(screen.queryByText(/Look for your order in it/)).toBeNull();
    await waitFor(() => expect(recordSave().disabled).toBe(false));
  });

  it("given an unclear record save > Save result stays off and sends nothing", async () => {
    api.record.mockRejectedValue(httpError(502, "Bad gateway"));
    renderPage();
    const form = await fillRequired();
    // Make the result edit first, so only the unclear record save can turn
    // Save result off.
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    expect(resultSave(panel).disabled).toBe(false);
    await userEvent.click(recordSave());
    expect(await within(form).findByRole("alert")).toBeTruthy();
    await waitFor(() => expect(resultSave(panel).disabled).toBe(true));
    await userEvent.click(resultSave(panel));
    expect(api.update).not.toHaveBeenCalled();
  });

  it("saves a result once on a double click", async () => {
    const late = deferred<TrackingTestOrder>();
    api.update.mockReturnValue(late.promise);
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.dblClick(resultSave(panel));
    expect(api.update).toHaveBeenCalledTimes(1);
    await act(async () => {
      late.resolve(order({ result: "tracked" }));
    });
  });

  it("after one result save answers > the next one sends", async () => {
    api.update
      .mockResolvedValueOnce(order({ result: "tracked" }))
      .mockResolvedValueOnce(
        order({ id: "t3", shopName: "Agoda", result: "tracked" }),
      );
    renderPage();
    const first = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(first).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.click(resultSave(first));
    await screen.findByText(/^Lazada TH: result saved as Tracked\./);
    await waitFor(() => expect(openParam()).toBeNull());
    const second = await openPanel("Agoda");
    await userEvent.selectOptions(
      within(second).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.click(resultSave(second));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(2));
  });

  it("saves a result once on two clicks in the same frame", async () => {
    const late = deferred<TrackingTestOrder>();
    api.update.mockReturnValue(late.promise);
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    const button = resultSave(panel);
    // Both clicks land before React renders the button off.
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update).toHaveBeenCalledTimes(1);
    await act(async () => {
      late.resolve(order({ result: "tracked" }));
    });
  });

  it("while a record save runs > Save result waits and sends nothing", async () => {
    const late = deferred<TrackingTestOrder>();
    api.record.mockReturnValue(late.promise);
    renderPage();
    await fillRequired();
    // The result is picked first: the field itself is off while a write runs.
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    expect(resultSave(panel).disabled).toBe(false);
    await userEvent.click(recordSave());
    expect(resultSave(panel).disabled).toBe(true);
    await userEvent.click(resultSave(panel));
    expect(api.update).not.toHaveBeenCalled();
    await act(async () => {
      late.resolve(order({ id: "new1", shopName: "Big C" }));
    });
    await screen.findByText(/^Test order at Big C saved/);
    const open = screen.getByRole("dialog", { name: /Lazada TH/ });
    await waitFor(() => expect(resultSave(open).disabled).toBe(false));
  });

  it.each(["admin", "super_admin"])(
    "given the %s role > the form and Save result are there",
    async (role) => {
      api.permissions.apiRole = role;
      renderPage();
      expect(
        await screen.findByRole("form", { name: "Record a test order" }),
      ).toBeTruthy();
      const panel = await openPanel("Lazada TH");
      expect(resultSave(panel)).toBeTruthy();
    },
  );

  it("given a panel open when a record save answers > focus stays in the panel", async () => {
    const late = deferred<TrackingTestOrder>();
    api.record.mockReturnValue(late.promise);
    renderPage();
    await fillRequired();
    await userEvent.click(recordSave());
    const panel = await openPanel("Shopee TH");
    await waitFor(() =>
      expect(panel.contains(document.activeElement)).toBe(true),
    );
    await act(async () => {
      late.resolve(order({ id: "new1", shopName: "Big C" }));
    });
    await screen.findByText(/^Test order at Big C saved/);
    expect(panel.contains(document.activeElement)).toBe(true);
  });

  it("given a save sent while the browser is offline > writes stay off", async () => {
    const online = vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    api.record.mockRejectedValue(new Error("Network Error"));
    try {
      renderPage();
      const form = await fillRequired();
      await userEvent.click(recordSave());
      expect(await within(form).findByText("You are offline.")).toBeTruthy();
      expect(recordSave().disabled).toBe(true);
      expect(
        screen.getByRole("button", { name: "Read the log again" }),
      ).toBeTruthy();
    } finally {
      online.mockRestore();
    }
  });

  it("given a good re-read from the form's check > the error line is cleared", async () => {
    api.record.mockRejectedValue(httpError(502, "Bad gateway"));
    renderPage();
    const form = await fillRequired();
    await userEvent.click(recordSave());
    expect(await within(form).findByRole("alert")).toBeTruthy();
    await userEvent.click(
      screen.getByRole("button", { name: "Read the log again" }),
    );
    await screen.findByText(/Look for your order in it/);
    await waitFor(() => expect(within(form).queryByRole("alert")).toBeNull());
  });

  it("announces the saved line from a region already on the page", async () => {
    api.record.mockResolvedValue(order({ id: "new1", shopName: "Big C" }));
    renderPage();
    await fillRequired();
    const before = screen.getAllByRole("status");
    await userEvent.click(recordSave());
    const words = await screen.findByText(/^Test order at Big C saved/);
    expect(before).toContain(words.closest("[role='status']"));
  });

  it("given a row the page cannot read > the counts say so, never 'all'", async () => {
    api.list.mockResolvedValue({ rows: [LAZADA, SHOPEE], sent: 3 });
    renderPage();
    expect(
      (
        await screen.findAllByText(
          "In 2 of the 3 logged test orders. 1 could not be read.",
        )
      ).length,
    ).toBe(3);
    expect(screen.queryByText(/^In all/)).toBeNull();
  });

  it("given a record save the log cannot be read after > says saved, that the log may not show it, and keeps writes on", async () => {
    api.record.mockResolvedValue(order({ id: "new1", shopName: "Big C" }));
    renderPage();
    const form = await fillRequired();
    await screen.findByText("Lazada TH");
    api.list.mockRejectedValue(httpError(502, "Bad gateway"));
    await userEvent.click(recordSave());
    expect(
      await screen.findByText(
        "Test order at Big C saved as Waiting. It is in the activity log. The log could not be read again, so it may not show this save yet.",
      ),
    ).toBeTruthy();
    // The server acknowledged it: the draft is cleared, so it is not sent twice.
    expect(
      (within(form).getByLabelText("Shop") as HTMLInputElement).value,
    ).toBe("");
    expect(
      screen.queryByText(/Writes stay off until the log is read again/),
    ).toBeNull();
    expect(api.record).toHaveBeenCalledTimes(1);
  });

  it("given a result save the log cannot be read after > says saved and that the log may not show it", async () => {
    api.update.mockResolvedValue(order({ result: "tracked" }));
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    api.list.mockRejectedValue(httpError(502, "Bad gateway"));
    await userEvent.click(resultSave(panel));
    expect(
      await screen.findByText(
        "Lazada TH: result saved as Tracked. It is in the activity log. The log could not be read again, so it may not show this save yet.",
      ),
    ).toBeTruthy();
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText(/Writes stay off until the log is read again/),
    ).toBeNull();
  });

  it("given a result save answered while offline > the held read does not count as a refresh", async () => {
    const late = deferred<TrackingTestOrder>();
    api.update.mockReturnValue(late.promise);
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.click(resultSave(panel));
    expect(api.update).toHaveBeenCalledTimes(1);
    onlineManager.setOnline(false);
    try {
      await act(async () => {
        late.resolve(order({ result: "tracked" }));
      });
      expect(
        await screen.findByText(
          /^Lazada TH: result saved as Tracked\..*The log could not be read again, so it may not show this save yet\.$/,
        ),
      ).toBeTruthy();
    } finally {
      onlineManager.setOnline(true);
    }
  });
});

describe("TestOrdersPage: round 3 review guards", () => {
  async function openPanel(shop: string) {
    const row = await logRow(shop);
    await userEvent.click(
      within(row).getByRole("button", { name: /^Set result/ }),
    );
    return screen.findByRole("dialog", { name: new RegExp(shop) });
  }

  function resultSave(panel: HTMLElement) {
    return within(panel).getByRole("button", {
      name: /^(Save result|Saving…)$/,
    }) as HTMLButtonElement;
  }

  it("given a re-read with the same result but another partner record > the alert stays and the typed id is kept", async () => {
    const client = appClient();
    render(
      <QueryClientProvider client={client}>
        <TestOrdersPage />
      </QueryClientProvider>,
    );
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.type(
      within(panel).getByLabelText(/Partner record id/),
      "123456",
    );
    // Another admin sets the same result, with a different partner record.
    api.list.mockResolvedValue([
      order({ result: "tracked", conversionId: "90512233" }),
      SHOPEE,
      AGODA,
    ]);
    await act(async () => {
      await client.invalidateQueries();
    });
    expect(
      await within(panel).findByText(
        /This order changed while you were editing/,
      ),
    ).toBeTruthy();
    // The typed id is not quietly replaced, and nothing can be saved over
    // the other admin's link until the admin starts from the latest.
    expect(
      (within(panel).getByLabelText(/Partner record id/) as HTMLInputElement)
        .value,
    ).toBe("123456");
    expect(resultSave(panel).disabled).toBe(true);
    await userEvent.click(resultSave(panel));
    expect(api.update).not.toHaveBeenCalled();
  });

  it("given a result save with no clear answer > the panel's own check reads again with the result words", async () => {
    api.update.mockRejectedValue(httpError(502, "Bad gateway"));
    renderPage();
    const panel = await openPanel("Lazada TH");
    await userEvent.selectOptions(
      within(panel).getByLabelText("Result"),
      "tracked",
    );
    await userEvent.click(resultSave(panel));
    expect(await within(panel).findByRole("alert")).toBeTruthy();
    const listCalls = api.list.mock.calls.length;
    await userEvent.click(
      within(panel).getByRole("button", { name: "Check if it was saved" }),
    );
    expect(
      await screen.findByText(
        /check each field you changed on that order: the result and the partner record ID/,
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/Look for your order in it/)).toBeNull();
    expect(api.list.mock.calls.length).toBeGreaterThan(listCalls);
    // The panel's failure line is cleared, and writes are back on.
    await waitFor(() => expect(within(panel).queryByRole("alert")).toBeNull());
    expect(resultSave(panel).disabled).toBe(false);
  });

  it("given rows the page cannot read > the caption says how many, in plain words", async () => {
    const rows = Array.from({ length: 98 }, (_, index) =>
      order({ id: `r${index}`, shopName: `Shop ${index}` }),
    );
    api.list.mockResolvedValue({ rows, sent: 100 });
    renderPage();
    const heading = await screen.findByRole("heading", {
      name: /^Test orders/,
      level: 2,
    });
    expect(heading.textContent).toBe("Test orders · 98 of 100 most recent");
    expect(
      screen.getByText(
        "Showing 98 of the 100 most recent test orders. 2 could not be read. Newest first. Open a row to set its result.",
      ),
    ).toBeTruthy();
  });

  it("given every row unreadable > says none could be read, never the empty log", async () => {
    api.list.mockResolvedValue({ rows: [], sent: 100 });
    renderPage();
    expect(
      await screen.findByText("No test orders could be read"),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "None of the 100 most recent test orders could be read. Tell the team that owns the test-order log.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("No test orders yet")).toBeNull();
    expect(screen.queryByRole("table", { name: "Test orders" })).toBeNull();
  });

  it("given every row read > the caption has no could-not-be-read sentence", async () => {
    renderPage();
    await logRow("Lazada TH");
    expect(
      screen.getByText("Newest first. Open a row to set its result."),
    ).toBeTruthy();
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });
});
