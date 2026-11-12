// @vitest-environment happy-dom
/**
 * Store orders redesign (#4261): one render test per drawn state 1A–1E.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  getStoreOrders: vi.fn(),
  setStoreOrderStatus: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  denied: new Set<string>(),
}));

vi.mock("@/lib/api/adminV2SettingsInboxStoreApi", () => ({
  getStoreOrders: api.getStoreOrders,
  setStoreOrderStatus: api.setStoreOrderStatus,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email: "admin@gogocash.co",
        role: perms.role,
        apiRole: perms.role === "viewer" ? "viewer" : "approver",
      },
    },
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: true,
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

vi.mock(
  "next/navigation",
  async () => (await import("../testing/addressHistory")).addressNavigationMock,
);

// A viewer in Manila (review M1 on #5806): the page's times are on the
// viewer's clock, so its note must name Manila, never Bangkok time.
vi.mock("../viewerClock", () => ({
  readViewerClock: () => ({ zone: "Asia/Manila", offsetMinutes: -480 }),
}));

import { BANGKOK_TIME_NOTE } from "../format";
import { MANILA_NOTE } from "../testing/viewerZone";
import StoreOrdersPage from "./StoreOrdersPage";
import {
  FIXTURE_HISTORY_WAITING,
  FIXTURE_LIST,
  FIXTURE_TO_PACK,
} from "./orderFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import {
  PHONE_WIDTH,
  stubViewportWidth,
} from "@/redesign/testing/narrowViewport";
import { stackedCard } from "@/redesign/testing/stackedCards";
import {
  chooseShow,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";
import { address, lagAddress, startAt } from "../testing/addressHistory";
import { storeOrdersViewCorrection } from "./storeOrdersAddress";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <StoreOrdersPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  startAt("/catalog/orders");
  perms.role = "admin";
  perms.denied.clear();
  api.getStoreOrders.mockResolvedValue([...FIXTURE_LIST]);
  api.setStoreOrderStatus.mockResolvedValue({
    ...FIXTURE_TO_PACK,
    status: "processing",
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("StoreOrdersPage: drawn states", () => {
  it("1A Store orders", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("GG-100241")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Store orders" }),
    ).toBeTruthy();
    // One zone note in the header, naming the clock the cells use.
    expect(screen.getAllByText(MANILA_NOTE)).toHaveLength(1);
    expect(screen.queryByText(BANGKOK_TIME_NOTE)).toBeNull();
    expect(screen.getAllByText("To pack").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Waiting for payment").length).toBeGreaterThan(
      0,
    );
    expect(screen.getByText("Packing")).toBeTruthy();
    expect(screen.getAllByText("Sent").length).toBeGreaterThan(0);
    expect(screen.getByText("1,490.00 THB")).toBeTruthy();
    expect(screen.getAllByText("somchai.k").length).toBeGreaterThan(0);
    expect(screen.getByText("Payment failed")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Start packing GG-100241" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("searchbox", { name: "Search orders" }),
    ).toBeTruthy();
  });

  it("1B An order opened", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Open GG-100241" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Open GG-100241" }));
    const panel = screen.getByRole("dialog", { name: "GG-100241" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByText("Wireless earbuds")).toBeTruthy();
    expect(within(panel).getByText("GH-EAR-001 · Black")).toBeTruthy();
    expect(within(panel).getByText("Paid by card")).toBeTruthy();
    expect(within(panel).getByText("Bought")).toBeTruthy();
    expect(within(panel).getByText("Paid")).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Start packing" }),
    ).toBeTruthy();
    expect(
      within(panel).getByRole("button", { name: "Mark as refunded" }),
    ).toBeTruthy();
  });

  it("1C Mark as refunded asks first with Stripe tick", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Open GG-100241" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Open GG-100241" }));
    const panel = screen.getByRole("dialog", { name: "GG-100241" });
    await user.click(
      within(panel).getByRole("button", { name: "Mark as refunded" }),
    );
    expect(
      screen.getByRole("heading", {
        name: "Mark GG-100241 as refunded?",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(/Return the money in Stripe yourself/i),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("I returned the money in Stripe"),
    ).toBeTruthy();
    expect(api.setStoreOrderStatus).not.toHaveBeenCalled();
  });

  it("1D No orders yet", async () => {
    api.getStoreOrders.mockResolvedValue([]);
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No orders yet")).toBeTruthy();
    });
    expect(
      screen.getByText(
        "Orders show here when a member pays in the GoGoCash store.",
      ),
    ).toBeTruthy();
  });

  it("1E Could not change status", async () => {
    const user = userEvent.setup();
    api.setStoreOrderStatus.mockRejectedValue({
      response: {
        data: { message: "Only paid orders can move to processing" },
      },
    });
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Start packing GG-100241" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Start packing GG-100241" }),
    );
    await waitFor(() => {
      expect(
        screen.getByText("Only paid orders can move to processing"),
      ).toBeTruthy();
    });
  });

  it("history without server fields shows Waiting on the server", async () => {
    const user = userEvent.setup();
    api.getStoreOrders.mockResolvedValue([FIXTURE_HISTORY_WAITING]);
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Open GG-100299" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Open GG-100299" }));
    const panel = screen.getByRole("dialog", { name: "GG-100299" });
    expect(within(panel).getByText("Waiting on the server")).toBeTruthy();
  });

  it("a member is the username over the ID, with Copy user ID of the username (D3)", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Store orders" });
    const row = within(table)
      .getAllByRole("row")
      .find((candidate) => within(candidate).queryByText("GG-100241"))!;
    expect(within(row).getByText("somchai.k")).toBeTruthy();
    expect(within(row).getAllByText("665f0c0ffee00000000000a1")).toHaveLength(
      1,
    );
    expect(
      within(row).getByRole("button", { name: "Copy user ID of somchai.k" }),
    ).toBeTruthy();
  });

  it("a member with no username: the user ID alone with Copy user ID, never a dash for the name (D3)", async () => {
    renderPage();
    const table = await screen.findByRole("table", { name: "Store orders" });
    const row = within(table)
      .getAllByRole("row")
      .find((candidate) => within(candidate).queryByText("GG-100160"))!;
    const headers = within(table)
      .getAllByRole("columnheader")
      .map((cell) => cell.textContent?.trim());
    const member = within(row).getAllByRole("cell")[headers.indexOf("Member")]!;
    expect(member.textContent).toBe("665f0c0ffee00000000000a3");
    expect(
      within(member).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
  });

  it("the panel's Member section: the username over the ID, or the ID alone with Copy user ID (D3)", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Open GG-100160" }),
    );
    const memberSection = (name: string) =>
      within(screen.getByRole("dialog", { name }))
        .getByRole("heading", { level: 3, name: "Member" })
        .closest("section") as HTMLElement;
    let section = memberSection("GG-100160");
    expect(section.textContent).toBe("Member665f0c0ffee00000000000a3");
    expect(
      within(section).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Open GG-100241" }));
    section = memberSection("GG-100241");
    expect(within(section).getByText("somchai.k")).toBeTruthy();
    expect(
      within(section).getAllByText("665f0c0ffee00000000000a1"),
    ).toHaveLength(1);
    expect(
      within(section).getByRole("button", {
        name: "Copy user ID of somchai.k",
      }),
    ).toBeTruthy();
  });

  it("hides Mark as refunded without payments:refund", async () => {
    const user = userEvent.setup();
    perms.denied.add("payments:refund");
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Open GG-100241" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Open GG-100241" }));
    const panel = screen.getByRole("dialog", { name: "GG-100241" });
    expect(
      within(panel).queryByRole("button", { name: "Mark as refunded" }),
    ).toBeNull();
    expect(
      within(panel).getByRole("button", { name: "Start packing" }),
    ).toBeTruthy();
  });
});

describe("StoreOrdersPage below 768px (#5707 S12)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one card per order under the page's h1, with its status, member, total, date and both actions", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Store orders" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(
      FIXTURE_LIST.length,
    );

    const card = stackedCard(list, "Order GG-100241");
    expect(card.heading.tagName).toBe("H2");
    expect(within(card.status()).getByText("To pack")).toBeTruthy();
    expect(card.fact("total").textContent).toBe("1,490.00 THB");
    expect(card.fact("member").textContent).toContain("somchai.k");
    expect(card.fact("made").textContent).toBeTruthy();
    expect(
      within(card.actions()).getByRole("button", {
        name: "Start packing GG-100241",
      }),
    ).toBeTruthy();

    await user.click(
      within(card.actions()).getByRole("button", { name: "Open GG-100241" }),
    );
    expect(screen.getByRole("dialog", { name: "GG-100241" })).toBeTruthy();
  });

  it("runs the next step from the card, once", async () => {
    stubViewportWidth(PHONE_WIDTH);
    const user = userEvent.setup();
    renderPage();
    const list = await screen.findByRole("list", { name: "Store orders" });
    await user.click(
      within(stackedCard(list, "Order GG-100241").actions()).getByRole(
        "button",
        { name: "Start packing GG-100241" },
      ),
    );
    await waitFor(() =>
      expect(api.setStoreOrderStatus).toHaveBeenCalledTimes(1),
    );
  });

  it("keeps the table from 768px", async () => {
    stubViewportWidth(768);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Store orders" }),
    ).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Store orders" })).toBeNull();
  });
});

describe("StoreOrdersPage: Show on page 1 (#5707)", () => {
  const many = Array.from({ length: 60 }, (_, i) => ({
    ...FIXTURE_LIST[i % FIXTURE_LIST.length],
    _id: `ord${String(i).padStart(4, "0")}`,
    order_number: `GG-9${String(i).padStart(4, "0")}`,
  }));

  it("draws the rows the chosen size says, without pressing Next first", async () => {
    api.getStoreOrders.mockResolvedValue(many);
    renderPage();
    const table = await screen.findByRole("table", { name: "Store orders" });
    await screen.findByText("GG-90000");
    const bodyRows = () => within(table).getAllByRole("row").length - 1;
    const nav = pagerNav();
    expect(bodyRows()).toBe(25);
    chooseShow(nav, 10);
    expect(pagerRange(nav)).toBe("Showing 1 to 10 of 60 results");
    expect(bodyRows()).toBe(10);
    chooseShow(nav, 50);
    expect(pagerRange(nav)).toBe("Showing 1 to 50 of 60 results");
    expect(bodyRows()).toBe(50);
    expect(screen.getByText("GG-90049")).toBeTruthy();
  });

  it("Show 50 that leaves one page keeps the pager, so 10 or 25 can be picked again (#5812 review r2, L4)", async () => {
    api.getStoreOrders.mockResolvedValue(many.slice(0, 30));
    renderPage();
    const table = await screen.findByRole("table", { name: "Store orders" });
    await screen.findByText("GG-90000");
    chooseShow(pagerNav(), 50);
    const nav = pagerNav();
    expect(pagerRange(nav)).toBe("Showing 1 to 30 of 30 results");
    expect(within(table).getAllByRole("row").length - 1).toBe(30);
    chooseShow(nav, 10);
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 10 of 30 results");
  });
});

function manyOrders(count = 60) {
  return Array.from({ length: count }, (_, i) => ({
    ...FIXTURE_LIST[i % FIXTURE_LIST.length]!,
    _id: `ord${String(i).padStart(4, "0")}`,
    order_number: `GG-9${String(i).padStart(4, "0")}`,
  }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Store orders keeps its view in the address (#5707)", () => {
  it("the page correction never names open", () => {
    const patch = storeOrdersViewCorrection(
      new URLSearchParams("open=bad id&size=15&status=nope"),
    );
    expect(patch).not.toHaveProperty("open");
    expect(patch).toEqual({ size: null, status: null });
  });

  it("a deep link restores the status, the page, the size and the open order", async () => {
    api.getStoreOrders.mockResolvedValue(manyOrders());
    startAt("/catalog/orders?status=to_pack&page=2&size=10&open=ord0000");
    renderPage();
    const table = await screen.findByRole("table", { name: "Store orders" });
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(
      "to_pack",
    );
    const nav = pagerNav();
    expect(within(nav).getByLabelText("Show")).toHaveValue("10");
    expect(pagerRange(nav)).toBe("Showing 11 to 20 of 20 results");
    expect(within(table).queryByText("GG-90000")).toBeNull();
    expect(within(table).getByText("GG-90030")).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "GG-90000" })).toBeTruthy();
    expect(address()).toBe(
      "/catalog/orders?status=to_pack&page=2&size=10&open=ord0000",
    );
  });

  it("Open adds one entry, and Back closes the order", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("button", { name: "Open GG-100241" });
    const before = window.history.length;
    await user.click(screen.getByRole("button", { name: "Open GG-100241" }));
    expect(address()).toBe("/catalog/orders?open=665f0c0ffee00000000000d1");
    expect(window.history.length).toBe(before + 1);
    expect(screen.getByRole("dialog", { name: "GG-100241" })).toBeTruthy();
    act(() => {
      window.history.back();
    });
    expect(address()).toBe("/catalog/orders");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    [
      "the Close order button",
      (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole("button", { name: "Close order" })),
    ],
    [
      "Escape",
      (user: ReturnType<typeof userEvent.setup>) => user.keyboard("{Escape}"),
    ],
  ])(
    "%s steps Back, so the next Back goes to the earlier view, not to the same order again",
    async (_how, close) => {
      const user = userEvent.setup();
      window.history.pushState(null, "", "/elsewhere");
      window.history.pushState(null, "", "/catalog/orders");
      renderPage();
      await user.click(
        await screen.findByRole("button", { name: "Open GG-100241" }),
      );
      expect(address()).toBe("/catalog/orders?open=665f0c0ffee00000000000d1");
      await close(user);
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(address()).toBe("/catalog/orders");
      act(() => {
        window.history.back();
      });
      expect(address()).toBe("/elsewhere");
    },
  );

  it("a status change rewrites this entry and leaves the open order", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Open GG-100241" }),
    );
    const before = window.history.length;
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "sent" },
    });
    await waitFor(() =>
      expect(address()).toBe(
        "/catalog/orders?open=665f0c0ffee00000000000d1&status=sent",
      ),
    );
    expect(window.history.length).toBe(before);
    expect(screen.getByRole("dialog", { name: "GG-100241" })).toBeTruthy();
    expect(screen.queryByText("GG-100242")).toBeNull();
    expect(screen.getByText("GG-100198")).toBeTruthy();
  });

  it("Next and Show rewrite this entry, Show 25 is never written, and a search stays out", async () => {
    api.getStoreOrders.mockResolvedValue(manyOrders());
    renderPage();
    await screen.findByText("GG-90000");
    const before = window.history.length;
    fireEvent.click(within(pagerNav()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/catalog/orders?page=2"));
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav(), 50);
    await waitFor(() => expect(address()).toBe("/catalog/orders?size=50"));
    chooseShow(pagerNav(), 25);
    await waitFor(() => expect(address()).toBe("/catalog/orders"));
    expect(window.history.length).toBe(before);
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "waiting_for_payment" },
    });
    await waitFor(() =>
      expect(address()).toBe("/catalog/orders?status=waiting_for_payment"),
    );
    expect(window.history.length).toBe(before);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search orders" }), {
      target: { value: "somchai.k" },
    });
    await waitFor(() =>
      expect(address()).toBe("/catalog/orders?status=waiting_for_payment"),
    );
    expect(address()).not.toContain("somchai");
    expect(window.history.length).toBe(before);
  });

  it("strips a bad open and keeps the other keys", async () => {
    startAt(
      "/catalog/orders?status=all&size=25&page=1&open=alice%40example.com&kept=1",
    );
    renderPage();
    await waitFor(() => expect(address()).toBe("/catalog/orders?kept=1"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("all");
  });

  it("keeps a well-formed open until the list answers, then drops one the rows do not have", async () => {
    const pending = deferred<typeof FIXTURE_LIST>();
    api.getStoreOrders.mockReturnValue(pending.promise);
    startAt("/catalog/orders?status=sent&open=ord-missing&kept=1");
    renderPage();
    expect(address()).toBe(
      "/catalog/orders?status=sent&open=ord-missing&kept=1",
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      pending.resolve([...FIXTURE_LIST]);
    });
    await waitFor(() =>
      expect(address()).toBe("/catalog/orders?status=sent&kept=1"),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue(
      "sent",
    );
  });

  it("a search typed on page 2 draws page 1 of the new search on its first render, not an empty page 2", async () => {
    api.getStoreOrders.mockResolvedValue(manyOrders());
    startAt("/catalog/orders?page=2");
    renderPage();
    await screen.findByText("GG-90025");
    // The address still names page 2 when the search first renders: the
    // router applies the write that drops it a task later.
    lagAddress();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search orders" }), {
      target: { value: "GG-90001" },
    });
    expect(screen.getByText("GG-90001")).toBeTruthy();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(address()).toBe("/catalog/orders");
    expect(screen.getByText("GG-90001")).toBeTruthy();
  });

  it("Next after a search draws page 2 of that search", async () => {
    api.getStoreOrders.mockResolvedValue(manyOrders());
    renderPage();
    await screen.findByText("GG-90000");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search orders" }), {
      target: { value: "GG-9" },
    });
    expect(pagerRange(pagerNav())).toBe("Showing 1 to 25 of 60 results");
    fireEvent.click(within(pagerNav()).getByRole("button", { name: "Next" }));
    await waitFor(() => expect(address()).toBe("/catalog/orders?page=2"));
    expect(pagerRange(pagerNav())).toBe("Showing 26 to 50 of 60 results");
    expect(screen.getByText("GG-90025")).toBeTruthy();
  });

  it("a deep link past the last page steps back to page 1 and draws it", async () => {
    api.getStoreOrders.mockResolvedValue(manyOrders());
    startAt("/catalog/orders?page=5&kept=1");
    renderPage();
    await waitFor(() => expect(address()).toBe("/catalog/orders?kept=1"));
    expect(await screen.findByText("GG-90000")).toBeTruthy();
  });

  it("a status change goes back to page 1", async () => {
    api.getStoreOrders.mockResolvedValue(manyOrders(100));
    startAt("/catalog/orders?page=2");
    renderPage();
    await screen.findByText("GG-90025");
    fireEvent.change(screen.getByRole("combobox", { name: "Status" }), {
      target: { value: "to_pack" },
    });
    await waitFor(() =>
      expect(address()).toBe("/catalog/orders?status=to_pack"),
    );
  });

  it("Clear filters in the empty state drops the status and the search, and keeps other keys", async () => {
    api.getStoreOrders.mockResolvedValue(manyOrders());
    startAt("/catalog/orders?status=to_pack&kept=1");
    renderPage();
    await screen.findByRole("table", { name: "Store orders" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search orders" }), {
      target: { value: "no-such-order" },
    });
    expect(
      await screen.findByText("No orders match these filters"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(address()).toBe("/catalog/orders?kept=1"));
    expect(
      screen.getByRole("searchbox", { name: "Search orders" }),
    ).toHaveValue("");
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("all");
    expect(await screen.findByText("GG-90000")).toBeTruthy();
  });
});
