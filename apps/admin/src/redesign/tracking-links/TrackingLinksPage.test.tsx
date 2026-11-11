// @vitest-environment happy-dom
/**
 * User tracking links redesign (#4228): one render test per drawn state 1A–1E,
 * plus viewer permission (no edit) and refused load words.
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
import {
  expectCardParts,
  expectCards,
  usePhoneWindow,
} from "@/redesign/testing/stackedCards";
import { formatDateTimeLine } from "@/redesign/format";

const api = vi.hoisted(() => ({
  getTrackingLinks: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  denied: new Set<string>(),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getTrackingLinks: api.getTrackingLinks,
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

import TrackingLinksPage from "./TrackingLinksPage";
import {
  FIXTURE_LOAD_ERROR,
  FIXTURE_TRACKING_LINKS,
} from "./trackingLinksFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { address, startAt } from "../testing/addressHistory";
import {
  chooseShow,
  findPagerNav,
  pagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TrackingLinksPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.denied.clear();
  startAt("/brands?tab=deeplink");
  api.getTrackingLinks.mockResolvedValue({
    data: FIXTURE_TRACKING_LINKS,
    total: FIXTURE_TRACKING_LINKS.length,
    page: 1,
    limit: 20,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TrackingLinksPage: drawn states", () => {
  it("1A User tracking links", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Banana IT TH - CPS")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "User tracking links" }),
    ).toBeTruthy();
    expect(screen.getByText("Banana IT TH - CPS")).toBeTruthy();
    expect(screen.getByText("Involve")).toBeTruthy();
    expect(
      screen.getAllByRole("button", { name: "View" }).length,
    ).toBeGreaterThan(0);
  });

  it("1B One link opened", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Banana IT TH - CPS")).toBeTruthy();
    });
    await user.click(screen.getAllByRole("button", { name: "View" })[0]!);
    expect(screen.getByText("Full link")).toBeTruthy();
    expect(screen.getByText("https://invol.co/mock-alice-banana")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Copy tracking link" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("link", { name: "Find linked records" }),
    ).toHaveAttribute("href", "/ops-search?q=68bf99fed9667685c1637608");
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });

  it("1C No match", async () => {
    api.getTrackingLinks.mockResolvedValue({
      data: [],
      total: 0,
      page: 1,
      limit: 20,
    });
    const user = userEvent.setup();
    renderPage();
    await user.type(
      screen.getByPlaceholderText(/User ID, email or source/i),
      "nobody@example.com",
    );
    await waitFor(() => {
      expect(screen.getByText("No match")).toBeTruthy();
    });
  });

  it("1D Loading", () => {
    api.getTrackingLinks.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading user tracking links")).toBeTruthy();
  });

  it("1E Could not load", async () => {
    api.getTrackingLinks.mockRejectedValue(new Error(FIXTURE_LOAD_ERROR));
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByText(/Could not load user tracking links/i),
      ).toBeTruthy();
    });
    expect(screen.getByText(FIXTURE_LOAD_ERROR)).toBeTruthy();
  });
});

describe("TrackingLinksPage: a member is shown by username, never by email (D3, #3667)", () => {
  it("the Member column shows the user ID alone with Copy user ID, never the email", async () => {
    renderPage();
    const table = await screen.findByRole("table", {
      name: "User tracking links",
    });
    const first = within(table).getAllByRole("row")[1]!;
    expect(within(first).getAllByText("68bf99fed9667685c1637608")).toHaveLength(
      1,
    );
    expect(
      within(first).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    expect(within(table).queryByText(/@example\.com/)).toBeNull();
  });

  it("the panel keeps the email as a contact field, apart from the name", async () => {
    const user = userEvent.setup();
    renderPage();
    const table = await screen.findByRole("table", {
      name: "User tracking links",
    });
    await user.click(
      within(table).getAllByRole("button", { name: "View" })[0]!,
    );
    expect(screen.getByText("alice@example.com")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Copy email" })).toBeTruthy();
  });
});

describe("TrackingLinksPage: permissions", () => {
  it("viewer analyst@gogocash.co sees View but no edit or decision control", async () => {
    perms.role = "viewer";
    perms.denied.add("brands:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Banana IT TH - CPS")).toBeTruthy();
    });
    expect(
      screen.getAllByRole("button", { name: "View" }).length,
    ).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
  });
});

describe("TrackingLinksPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each link as an h2 card named for its shop and member, with its partner and View button", async () => {
    renderPage();
    await screen.findByRole("list", { name: "User tracking links" });
    const cards = expectCards(
      "User tracking links",
      "Banana IT TH - CPS link by 68bf99fed9667685c1637608",
      2,
    );
    // The shop column says only what the name says: no More details.
    expectCardParts(cards[0], {
      facts: ["Member", "Partner", "Clicks", "Made"],
      folded: [],
      action: "View",
    });
    expect(within(cards[0]).getByText("Involve")).toBeTruthy();
  });

  it("given one member made two links to one shop > then each card adds when it was made", async () => {
    const first = FIXTURE_TRACKING_LINKS[0];
    const again = {
      ...first,
      id: "tl-1b",
      createDate: "2026-10-03T05:00:00.000Z",
    };
    api.getTrackingLinks.mockResolvedValue({
      data: [first, again],
      total: 2,
      page: 1,
      limit: 20,
    });
    renderPage();
    await screen.findByRole("list", { name: "User tracking links" });
    const title = `${first.offerName} link by ${first.userId}`;
    const cards = expectCards(
      "User tracking links",
      `${title}, made ${formatDateTimeLine(first.createDate)}`,
      2,
    );
    expect(within(cards[1]).getByRole("heading").textContent).toBe(
      `${title}, made ${formatDateTimeLine(again.createDate)}`,
    );
  });
});

describe("TrackingLinksPage: Clear filters (#5812 review M3)", () => {
  it("empties the search, reads the unfiltered list again and keeps focus off the page body", async () => {
    api.getTrackingLinks.mockImplementation(
      async ({ search }: { search?: string }) =>
        search
          ? { data: [], total: 0, page: 1, limit: 25 }
          : {
              data: FIXTURE_TRACKING_LINKS,
              total: FIXTURE_TRACKING_LINKS.length,
              page: 1,
              limit: 25,
            },
    );
    renderPage();
    await screen.findByText("Banana IT TH - CPS");
    const box = screen.getByRole("searchbox", { name: "Find a tracking link" });
    fireEvent.change(box, { target: { value: "nobody@example.com" } });
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    expect(screen.getByText("No match")).toBeTruthy();
    const readsBefore = api.getTrackingLinks.mock.calls.length;
    clear.focus();
    fireEvent.click(clear);
    expect(box).toHaveValue("");
    // The applied search goes at once, not a typing pause later (#5812
    // review r2, M1): the unfiltered list is already in the cache.
    expect(screen.queryByText("No match")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const [query] of api.getTrackingLinks.mock.calls.slice(readsBefore)) {
      expect(query).toEqual({ page: 1, limit: 25, search: "" });
    }
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("TrackingLinksPage: Show on page 1 (#5707)", () => {
  it("reads again at the size picked, without pressing Next first, and never serves a 25-row page as 50", async () => {
    api.getTrackingLinks.mockResolvedValue({
      data: FIXTURE_TRACKING_LINKS,
      total: 80,
      page: 1,
      limit: 25,
    });
    renderPage();
    const nav = await findPagerNav("User tracking links pages");
    await waitFor(() =>
      expect(api.getTrackingLinks).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 25 }),
      ),
    );
    chooseShow(nav, 50);
    await waitFor(() =>
      expect(api.getTrackingLinks).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    // A new size is a new read, so the pager is drawn again once it lands.
    const after = await findPagerNav("User tracking links pages");
    expect(pagerRange(after)).toBe("Showing 1 to 50 of 80 results");
    chooseShow(after, 10);
    await waitFor(() =>
      expect(api.getTrackingLinks).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 10 }),
      ),
    );
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("TrackingLinksPage: the pager keeps focus while the next read is out (#5812 review r2, L2)", () => {
  const page80 = (limit: number) => ({
    data: FIXTURE_TRACKING_LINKS,
    total: 80,
    page: 1,
    limit,
  });

  it("Show stays focused, and the rows stay drawn, while the new size loads and after it lands", async () => {
    api.getTrackingLinks.mockResolvedValue(page80(25));
    renderPage();
    const nav = await findPagerNav("User tracking links pages");
    await screen.findByText("Banana IT TH - CPS");
    const later = deferred<ReturnType<typeof page80>>();
    api.getTrackingLinks.mockReturnValueOnce(later.promise);
    const show = within(nav).getByLabelText("Show");
    show.focus();
    chooseShow(nav, 50);
    await waitFor(() =>
      expect(api.getTrackingLinks).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    expect(show.isConnected).toBe(true);
    expect(document.activeElement).toBe(show);
    expect(screen.getByText("Banana IT TH - CPS")).toBeTruthy();
    await act(async () => later.resolve(page80(50)));
    expect(pagerRange(nav)).toBe("Showing 1 to 50 of 80 results");
    expect(document.activeElement).toBe(show);
  });

  it("a new search after one that found nothing loads, and never answers with the last search's empty list", async () => {
    api.getTrackingLinks.mockImplementation(
      async ({ search }: { search?: string }) =>
        search ? { data: [], total: 0, page: 1, limit: 25 } : page80(25),
    );
    renderPage();
    await screen.findByText("Banana IT TH - CPS");
    const box = screen.getByRole("searchbox", { name: "Find a tracking link" });
    fireEvent.change(box, { target: { value: "nobody" } });
    expect(await screen.findByText("No match")).toBeTruthy();
    const later = deferred<ReturnType<typeof page80>>();
    api.getTrackingLinks.mockReturnValueOnce(later.promise);
    fireEvent.change(box, { target: { value: "banana" } });
    await waitFor(() =>
      expect(api.getTrackingLinks).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "banana" }),
      ),
    );
    expect(screen.queryByText("No match")).toBeNull();
    expect(screen.getByText("Loading user tracking links")).toBeTruthy();
    await act(async () => later.resolve(page80(25)));
    expect(await screen.findByText("Banana IT TH - CPS")).toBeTruthy();
  });

  it("Next stays focused while the next page loads", async () => {
    api.getTrackingLinks.mockResolvedValue(page80(25));
    renderPage();
    const nav = await findPagerNav("User tracking links pages");
    const later = deferred<ReturnType<typeof page80>>();
    api.getTrackingLinks.mockReturnValueOnce(later.promise);
    const next = within(nav).getByRole("button", { name: "Next" });
    next.focus();
    fireEvent.click(next);
    await waitFor(() =>
      expect(api.getTrackingLinks).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 25 }),
      ),
    );
    expect(next.isConnected).toBe(true);
    expect(document.activeElement).toBe(next);
    await act(async () => later.resolve(page80(25)));
    expect(document.activeElement).toBe(next);
  });
});

describe("User tracking links keeps its view in the address (#5707)", () => {
  const many = {
    data: FIXTURE_TRACKING_LINKS,
    total: 80,
    page: 1,
    limit: 25,
  };

  it("a deep link restores the page, the size and the open link, and keeps tab", async () => {
    startAt("/brands?tab=deeplink&page=2&size=50&open=tl-1");
    api.getTrackingLinks.mockResolvedValue({ ...many, limit: 50 });
    renderPage();
    const nav = await findPagerNav("User tracking links pages");
    expect(within(nav).getByLabelText("Show")).toHaveValue("50");
    expect(
      screen.getByRole("dialog", { name: "Banana IT TH - CPS" }),
    ).toBeTruthy();
    expect(api.getTrackingLinks).toHaveBeenLastCalledWith({
      page: 2,
      limit: 50,
      search: "",
    });
    expect(address()).toBe("/brands?tab=deeplink&page=2&size=50&open=tl-1");
  });

  it("View adds one entry, and Back closes the panel and keeps tab", async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText("Banana IT TH - CPS");
    const before = window.history.length;
    await user.click(screen.getAllByRole("button", { name: "View" })[0]!);
    expect(address()).toBe("/brands?tab=deeplink&open=tl-1");
    expect(window.history.length).toBe(before + 1);
    expect(
      screen.getByRole("dialog", { name: "Banana IT TH - CPS" }),
    ).toBeTruthy();
    act(() => window.history.back());
    expect(address()).toBe("/brands?tab=deeplink");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("Next and Show rewrite this entry, Show 25 is never written, and Show 50 survives a remount", async () => {
    api.getTrackingLinks.mockResolvedValue(many);
    renderPage();
    await findPagerNav("User tracking links pages");
    const before = window.history.length;
    fireEvent.click(
      within(pagerNav("User tracking links pages")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() => expect(address()).toBe("/brands?tab=deeplink&page=2"));
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav("User tracking links pages"), 50);
    await waitFor(() => expect(address()).toBe("/brands?tab=deeplink&size=50"));
    chooseShow(pagerNav("User tracking links pages"), 25);
    await waitFor(() => expect(address()).toBe("/brands?tab=deeplink"));
    expect(window.history.length).toBe(before);
    chooseShow(pagerNav("User tracking links pages"), 50);
    await waitFor(() => expect(address()).toBe("/brands?tab=deeplink&size=50"));
    cleanup();
    renderPage();
    await waitFor(() =>
      expect(api.getTrackingLinks).toHaveBeenLastCalledWith({
        page: 1,
        limit: 50,
        search: "",
      }),
    );
    expect(address()).toBe("/brands?tab=deeplink&size=50");
  });

  it("a typed email stays out of the address and the page goes back to 1", async () => {
    api.getTrackingLinks.mockResolvedValue(many);
    renderPage();
    await findPagerNav("User tracking links pages");
    const before = window.history.length;
    fireEvent.click(
      within(pagerNav("User tracking links pages")).getByRole("button", {
        name: "Next",
      }),
    );
    await waitFor(() => expect(address()).toBe("/brands?tab=deeplink&page=2"));
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Find a tracking link" }),
      { target: { value: "alice@example.com" } },
    );
    await waitFor(() => expect(address()).toBe("/brands?tab=deeplink"));
    expect(address()).not.toContain("alice");
    expect(window.history.length).toBe(before);
    await waitFor(() =>
      expect(api.getTrackingLinks).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        search: "alice@example.com",
      }),
    );
  });

  it("drops a size this page would not write, and leaves a bad open and page to the kit", async () => {
    startAt(
      "/brands?tab=deeplink&size=15&page=0&open=alice%40example.com&kept=1",
    );
    renderPage();
    await waitFor(() => expect(address()).toBe("/brands?tab=deeplink&kept=1"));
    await waitFor(() =>
      expect(api.getTrackingLinks).toHaveBeenLastCalledWith({
        page: 1,
        limit: 25,
        search: "",
      }),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("keeps a well-formed open until the list answers, then drops one the rows do not have", async () => {
    const pending = deferred<typeof many>();
    api.getTrackingLinks.mockReturnValue(pending.promise);
    startAt("/brands?tab=deeplink&open=tl-missing");
    renderPage();
    expect(address()).toBe("/brands?tab=deeplink&open=tl-missing");
    expect(screen.queryByRole("dialog")).toBeNull();
    await act(async () => {
      pending.resolve({
        data: FIXTURE_TRACKING_LINKS,
        total: FIXTURE_TRACKING_LINKS.length,
        page: 1,
        limit: 25,
      });
    });
    await waitFor(() => expect(address()).toBe("/brands?tab=deeplink"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
