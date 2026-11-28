// @vitest-environment happy-dom
/**
 * Tracking liveness redesign (#4230): one render test per drawn state 1A–1F.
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

const api = vi.hoisted(() => ({
  getTrackingLivenessList: vi.fn(),
  getTrackingLivenessRun: vi.fn(),
  postTrackingLivenessCatalogProbe: vi.fn(),
  postTrackingLivenessCatalogSync: vi.fn(),
  postTrackingLivenessProbe: vi.fn(),
  postTrackingLivenessRelink: vi.fn(),
  postTrackingLivenessUnhide: vi.fn(),
  postTrackingLivenessRelinkScan: vi.fn(),
  postTrackingLivenessClearOverride: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "super_admin" as string,
  canMutateGlobal: true,
}));

const nav = vi.hoisted(() => ({ search: "" }));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getTrackingLivenessList: api.getTrackingLivenessList,
  getTrackingLivenessRun: api.getTrackingLivenessRun,
  postTrackingLivenessCatalogProbe: api.postTrackingLivenessCatalogProbe,
  postTrackingLivenessCatalogSync: api.postTrackingLivenessCatalogSync,
  postTrackingLivenessClearOverride: api.postTrackingLivenessClearOverride,
  postTrackingLivenessProbe: api.postTrackingLivenessProbe,
  postTrackingLivenessRelink: api.postTrackingLivenessRelink,
  postTrackingLivenessRelinkScan: api.postTrackingLivenessRelinkScan,
  postTrackingLivenessUnhide: api.postTrackingLivenessUnhide,
}));

vi.mock("@/components/offer/PartnerListGuardPanel", () => ({
  default: () => null,
}));

vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(nav.search),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    canMutateGlobal: perms.canMutateGlobal,
    apiRole: perms.role === "viewer" ? "viewer" : "approver",
    role: perms.role,
  }),
}));

import TrackingLivenessPage from "./TrackingLivenessPage";
import {
  FIXTURE_LIST,
  FIXTURE_RELINK_ROW,
  FIXTURE_SHOW_AGAIN_ROW,
} from "./livenessFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";
import { httpFailure, kitActions } from "@/redesign/testing/errorKit";
import {
  chooseShow,
  findPagerNav,
  pagerRange,
} from "@/redesign/testing/pagerControls";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TrackingLivenessPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  nav.search = "";
  perms.role = "super_admin";
  perms.canMutateGlobal = true;
  api.getTrackingLivenessList.mockResolvedValue(FIXTURE_LIST);
  api.getTrackingLivenessRun.mockResolvedValue({
    _id: "run-1",
    kind: "catalog_probe",
    status: "succeeded",
    total: 1,
    completed: 1,
    counts: {},
    error_code: null,
    started_at: null,
    finished_at: null,
    progressed_at: null,
    actor_type: "admin",
    actor_label: "admin",
  });
  api.postTrackingLivenessCatalogProbe.mockResolvedValue({ run_id: "run-1" });
  api.postTrackingLivenessCatalogSync.mockResolvedValue({ run_id: "run-2" });
  api.postTrackingLivenessProbe.mockResolvedValue(FIXTURE_LIST.data[0]);
  api.postTrackingLivenessRelink.mockResolvedValue(FIXTURE_RELINK_ROW);
  api.postTrackingLivenessUnhide.mockResolvedValue(FIXTURE_SHOW_AGAIN_ROW);
  api.postTrackingLivenessRelinkScan.mockResolvedValue({
    run_id: "run-3",
    status: "queued",
  });
  api.postTrackingLivenessClearOverride.mockResolvedValue(FIXTURE_LIST.data[0]);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("TrackingLivenessPage: drawn states", () => {
  it("1A Tracking liveness", async () => {
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("table", { name: "Tracking liveness" }),
      ).toBeTruthy();
    });
    const table = screen.getByRole("table", { name: "Tracking liveness" });
    expect(
      screen.getByRole("heading", { level: 1, name: "Tracking liveness" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Lands on the shop/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Stops at a paused page/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Partner moved the link/i }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /Not tested yet/i }),
    ).toBeTruthy();
    expect(within(table).getByText("AccessTrade")).toBeTruthy();
    expect(within(table).getByText("Optimise")).toBeTruthy();
    expect(within(table).getByText("Impact")).toBeTruthy();
    expect(within(table).getByText("Trip.com")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Sync the Involve catalog" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Test every link" }),
    ).toBeTruthy();
    // Problems first: paused brands before merchant.
    const names = within(table)
      .getAllByRole("row")
      .slice(1)
      .map((row) => row.textContent ?? "");
    const doubleA = names.findIndex((text) => text.includes("Double A"));
    const trip = names.findIndex((text) => text.includes("Trip.com"));
    expect(doubleA).toBeGreaterThanOrEqual(0);
    expect(trip).toBeGreaterThan(doubleA);
  });

  it("1B Sync the catalog", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Sync the Involve catalog" }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: "Sync the Involve catalog" }),
    );
    expect(
      screen.getByRole("heading", { name: "Sync the Involve catalog?" }),
    ).toBeTruthy();
    expect(screen.getByText(/about five minutes/i)).toBeTruthy();
  });

  it("1C Re-link", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Re-link Lazada TH/i }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", { name: /Re-link Lazada TH/i }),
    );
    expect(
      screen.getByRole("table", {
        name: "Compare the old and new tracking links",
      }),
    ).toBeTruthy();
    expect(screen.getByText("Tested just now")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Re-link this brand" }),
    ).toBeTruthy();
  });

  it("1D Show again", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: /Show again Agoda/i }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: /Show again Agoda/i }));
    expect(
      screen.getByRole("heading", { name: "Show Agoda again?" }),
    ).toBeTruthy();
    expect(
      screen.getByText(/I opened this link myself and it landed on the shop/i),
    ).toBeTruthy();
  });

  it("1E Loading", () => {
    api.getTrackingLivenessList.mockReturnValue(new Promise(() => {}));
    renderPage();
    expect(screen.getByText("Loading tracking liveness")).toBeTruthy();
  });

  it("1F Could not load", async () => {
    api.getTrackingLivenessList.mockRejectedValue(new Error("timeout"));
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByText(/Could not load tracking liveness/i),
      ).toBeTruthy();
    });
  });
});

/** The list with Double A held visible by an override (`skip_auto_hide`). */
const WITH_OVERRIDE = {
  ...FIXTURE_LIST,
  data: FIXTURE_LIST.data.map((row) =>
    row._id === "tl-paused-involve" ? { ...row, skip_auto_hide: true } : row,
  ),
};

describe("TrackingLivenessPage: the classic page's three actions (#5474)", () => {
  it("Scan unique relinks starts the scan and shows its progress", async () => {
    const user = userEvent.setup();
    api.getTrackingLivenessRun.mockResolvedValue({
      _id: "run-3",
      kind: "relink_scan",
      status: "running",
      total: 4,
      completed: 1,
      counts: {},
      error_code: null,
      started_at: null,
      finished_at: null,
      progressed_at: null,
      actor_type: "admin",
      actor_label: "admin",
    });
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Scan unique relinks" }),
    );
    expect(api.postTrackingLivenessRelinkScan).toHaveBeenCalledTimes(1);
    expect(
      await screen.findByText(/Scanning unique relinks: 1 of 4 done/),
    ).toBeTruthy();
  });

  it("a refused scan shows the server's words", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessRelinkScan.mockImplementation(() =>
      Promise.reject(httpFailure(409, "A scan is already running.")),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Scan unique relinks" }),
    );
    expect(await screen.findByText(/A scan is already running\./)).toBeTruthy();
  });

  it("Override unhide asks for a reason of at least 20 characters, then keeps serving the brand", async () => {
    const user = userEvent.setup();
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Override unhide Double A" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Keep serving Double A?",
    });
    const confirm = within(dialog).getByRole("button", {
      name: "Override unhide",
    });
    expect(confirm).toBeDisabled();
    const reason = within(dialog).getByRole("textbox", { name: "Reason" });
    await user.type(reason, "   too short   ");
    expect(confirm).toBeDisabled();
    await user.clear(reason);
    await user.type(reason, "  Partner confirmed the link is live again  ");
    expect(confirm).toBeEnabled();
    await user.click(confirm);
    await waitFor(() =>
      expect(api.postTrackingLivenessUnhide).toHaveBeenCalledWith(
        "tl-paused-involve",
        { override: true, reason: "Partner confirmed the link is live again" },
      ),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("dialog", { name: "Keep serving Double A?" }),
      ).toBeNull(),
    );
  });

  it("a refused override stays in its dialog in the server's words", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessUnhide.mockImplementation(() =>
      Promise.reject(httpFailure(403, "Only a Super Admin can override.")),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Override unhide Double A" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Keep serving Double A?",
    });
    await user.type(
      within(dialog).getByRole("textbox", { name: "Reason" }),
      "Partner confirmed the link is live again",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Override unhide" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Only a Super Admin can override.",
    );
  });

  it("Clear override asks first, then clears it", async () => {
    const user = userEvent.setup();
    api.getTrackingLivenessList.mockResolvedValue(WITH_OVERRIDE);
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Clear override Double A" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Clear the override on Double A?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Clear override" }),
    );
    await waitFor(() =>
      expect(api.postTrackingLivenessClearOverride).toHaveBeenCalledWith(
        "tl-paused-involve",
      ),
    );
  });

  it("who sees what: a Super Admin all three, an Admin only the scan, a viewer none", async () => {
    api.getTrackingLivenessList.mockResolvedValue(WITH_OVERRIDE);
    renderPage();
    expect(
      await screen.findByRole("button", { name: "Scan unique relinks" }),
    ).toBeTruthy();
    expect(
      await screen.findByRole("button", { name: "Override unhide Double A" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Clear override Double A" }),
    ).toBeTruthy();
    cleanup();

    perms.role = "admin";
    renderPage();
    expect(
      await screen.findByRole("button", { name: "Scan unique relinks" }),
    ).toBeTruthy();
    await screen.findByText("Double A");
    expect(
      screen.queryByRole("button", { name: "Override unhide Double A" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Clear override Double A" }),
    ).toBeNull();
    cleanup();

    perms.role = "viewer";
    perms.canMutateGlobal = false;
    renderPage();
    await screen.findByText("Double A");
    expect(
      screen.queryByRole("button", { name: "Scan unique relinks" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: /Override unhide|Clear override/ }),
    ).toBeNull();
  });
});

describe("TrackingLivenessPage below 768px (#5707 S12)", () => {
  usePhoneWindow();

  it("draws each brand as an h2 card with where it lands, when it was tested and its row actions", async () => {
    renderPage();
    await screen.findByRole("list", { name: "Tracking liveness" });
    const cards = expectCards("Tracking liveness", "Double A", 2);
    // Whether members see the brand is the card's status pill, not a fold.
    expectCardParts(cards[0], {
      status: "Hidden",
      facts: ["Offer", "Where it lands", "Last tested"],
      folded: ["Brand"],
      action: "Test again Double A",
    });
    const text = cards.map((card) => card.textContent ?? "");
    expect(text.some((t) => t.includes("Trip.com"))).toBe(true);
    expect(text.some((t) => t.includes("AccessTrade"))).toBe(true);
  });

  it("given one brand name on two offers > then each card adds its offer ID", async () => {
    const [trip] = FIXTURE_LIST.data;
    api.getTrackingLivenessList.mockResolvedValue({
      ...FIXTURE_LIST,
      data: [
        trip,
        {
          ...trip,
          _id: "tl-merchant-involve-2",
          offer_id: 4999,
          provider_offer_id: null,
        },
      ],
      total: 2,
    });
    renderPage();
    await screen.findByRole("list", { name: "Tracking liveness" });
    const cards = expectCards(
      "Tracking liveness",
      "Trip.com, offer 4216 → 5103",
      2,
    );
    expect(within(cards[1]).getByRole("heading").textContent).toBe(
      "Trip.com, offer 4999",
    );
  });
});

describe("TrackingLivenessPage: an empty list and Clear filters (#5812 review M3, M4)", () => {
  it("empty with no hop filter or search > says there are no brands yet, with no Clear filters that would change nothing", async () => {
    api.getTrackingLivenessList.mockResolvedValue({
      ...FIXTURE_LIST,
      data: [],
      total: 0,
      totalPages: 0,
    });
    renderPage();
    expect(await screen.findByText("No brands yet")).toBeTruthy();
    expect(screen.queryByText("No brands match")).toBeNull();
    expect(screen.queryByRole("button", { name: "Clear filters" })).toBeNull();
  });

  // One filter at a time: each one makes the list filtered, so the words say
  // so and Clear filters is offered (#5812 review r2, M1).
  it.each([
    [
      "the hop frame",
      () =>
        fireEvent.click(
          screen.getByRole("button", { name: /Lands on the shop/i }),
        ),
    ],
    [
      "the search",
      () =>
        fireEvent.change(
          screen.getByRole("searchbox", { name: "Search brands" }),
          { target: { value: "zz" } },
        ),
    ],
  ])(
    "empty with only %s set > No brands match, with Clear filters",
    async (_label, pick) => {
      api.getTrackingLivenessList.mockImplementation(
        async (query: { hop_class?: string; search?: string }) =>
          query.hop_class || query.search
            ? { ...FIXTURE_LIST, data: [], total: 0, totalPages: 0 }
            : FIXTURE_LIST,
      );
      renderPage();
      await screen.findByRole("table", { name: "Tracking liveness" });
      pick();
      expect(await screen.findByText("No brands match")).toBeTruthy();
      expect(screen.queryByText("No brands yet")).toBeNull();
      expect(
        screen.getByRole("button", { name: "Clear filters" }),
      ).toBeTruthy();
    },
  );

  // GET /admin/tracking-liveness allows 60 reads a minute per admin. The list
  // reads once typing pauses, never once per key (#5812 review r3, L2).
  it("search > reads once typing pauses, never once per key", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Tracking liveness" });
    const box = screen.getByRole("searchbox", { name: "Search brands" });
    for (const value of ["s", "sh", "sho", "shop"]) {
      fireEvent.change(box, { target: { value } });
    }
    expect(box).toHaveValue("shop");
    await waitFor(() =>
      expect(api.getTrackingLivenessList).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "shop", page: 1 }),
      ),
    );
    const searches = api.getTrackingLivenessList.mock.calls
      .map(([query]) => (query as { search?: string }).search)
      .filter(Boolean);
    expect(searches).toEqual(["shop"]);
  });

  it("Clear filters > lets go of the hop frame, empties the search, reads every brand again and keeps focus off the page body", async () => {
    api.getTrackingLivenessList.mockImplementation(
      async (query: { hop_class?: string; search?: string }) =>
        query.hop_class || query.search
          ? { ...FIXTURE_LIST, data: [], total: 0, totalPages: 0 }
          : FIXTURE_LIST,
    );
    const user = userEvent.setup();
    renderPage();
    await screen.findByRole("table", { name: "Tracking liveness" });
    await user.click(
      screen.getByRole("button", { name: /Lands on the shop/i }),
    );
    expect(
      await screen.findByRole("button", {
        name: /Lands on the shop/i,
        pressed: true,
      }),
    ).toBeTruthy();
    await user.clear(screen.getByRole("searchbox", { name: "Search brands" }));
    await user.paste("zz");
    // The search reads once typing pauses (#5812 review r3, L2), so its own
    // empty answer comes after the frame's.
    await waitFor(() =>
      expect(api.getTrackingLivenessList).toHaveBeenLastCalledWith(
        expect.objectContaining({ hop_class: "merchant", search: "zz" }),
      ),
    );
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    const readsBefore = api.getTrackingLivenessList.mock.calls.length;
    await user.click(clear);
    expect(
      await screen.findByRole("table", { name: "Tracking liveness" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("searchbox", { name: "Search brands" }),
    ).toHaveValue("");
    expect(
      screen.getByRole("button", { name: /Lands on the shop/i }),
    ).toHaveAttribute("aria-pressed", "false");
    for (const [query] of api.getTrackingLivenessList.mock.calls.slice(
      readsBefore,
    )) {
      expect(query).toEqual({
        page: 1,
        limit: 25,
        hop_class: undefined,
        search: undefined,
      });
    }
    expect(document.activeElement).not.toBe(document.body);
  });
});

describe("TrackingLivenessPage: Show on page 1 (#5707)", () => {
  it("reads again at the size picked, without pressing Next first", async () => {
    api.getTrackingLivenessList.mockResolvedValue({
      ...FIXTURE_LIST,
      total: 80,
      totalPages: 4,
    });
    renderPage();
    const nav = await findPagerNav("Tracking liveness pages");
    await waitFor(() =>
      expect(api.getTrackingLivenessList).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 25 }),
      ),
    );
    chooseShow(nav, 50);
    await waitFor(() =>
      expect(api.getTrackingLivenessList).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    // A new size is a new read, so the pager is drawn again once it lands.
    const after = await findPagerNav("Tracking liveness pages");
    expect(pagerRange(after)).toBe("Showing 1 to 50 of 80 results");
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("TrackingLivenessPage: the list keeps its controls while the next read is out (#5812 review r2, L2)", () => {
  const list80 = { ...FIXTURE_LIST, total: 80, totalPages: 4 };

  it("Show stays focused, and the rows stay drawn, while the new size loads and after it lands", async () => {
    api.getTrackingLivenessList.mockResolvedValue(list80);
    renderPage();
    const pager = await findPagerNav("Tracking liveness pages");
    const later = deferred<typeof list80>();
    api.getTrackingLivenessList.mockReturnValueOnce(later.promise);
    const show = within(pager).getByLabelText("Show");
    show.focus();
    chooseShow(pager, 50);
    await waitFor(() =>
      expect(api.getTrackingLivenessList).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 1, limit: 50 }),
      ),
    );
    expect(show.isConnected).toBe(true);
    expect(document.activeElement).toBe(show);
    expect(
      screen.getByRole("table", { name: "Tracking liveness" }),
    ).toBeTruthy();
    await act(async () => later.resolve(list80));
    expect(pagerRange(pager)).toBe("Showing 1 to 50 of 80 results");
    expect(document.activeElement).toBe(show);
  });

  it("Next stays focused while the next page loads", async () => {
    api.getTrackingLivenessList.mockResolvedValue(list80);
    renderPage();
    const pager = await findPagerNav("Tracking liveness pages");
    const later = deferred<typeof list80>();
    api.getTrackingLivenessList.mockReturnValueOnce(later.promise);
    const next = within(pager).getByRole("button", { name: "Next" });
    next.focus();
    fireEvent.click(next);
    await waitFor(() =>
      expect(api.getTrackingLivenessList).toHaveBeenLastCalledWith(
        expect.objectContaining({ page: 2, limit: 25 }),
      ),
    );
    expect(document.activeElement).toBe(next);
    await act(async () => later.resolve(list80));
    expect(document.activeElement).toBe(next);
  });

  it("typing a search keeps the search box, and focus in it, while the read is out", async () => {
    renderPage();
    await screen.findByRole("table", { name: "Tracking liveness" });
    const later = deferred<typeof FIXTURE_LIST>();
    api.getTrackingLivenessList.mockReturnValueOnce(later.promise);
    const box = screen.getByRole("searchbox", { name: "Search brands" });
    box.focus();
    fireEvent.change(box, { target: { value: "sho" } });
    await waitFor(() =>
      expect(api.getTrackingLivenessList).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: "sho" }),
      ),
    );
    expect(box.isConnected).toBe(true);
    expect(document.activeElement).toBe(box);
    await act(async () => later.resolve(FIXTURE_LIST));
    expect(document.activeElement).toBe(box);
  });

  it("Clear filters on a list opened filtered never says there are no brands while every brand loads", async () => {
    nav.search = "search=zz";
    api.getTrackingLivenessList.mockResolvedValue({
      ...FIXTURE_LIST,
      data: [],
      total: 0,
      totalPages: 0,
    });
    renderPage();
    const clear = await screen.findByRole("button", { name: "Clear filters" });
    const later = deferred<typeof FIXTURE_LIST>();
    api.getTrackingLivenessList.mockReturnValueOnce(later.promise);
    fireEvent.click(clear);
    await waitFor(() =>
      expect(api.getTrackingLivenessList).toHaveBeenLastCalledWith(
        expect.objectContaining({ search: undefined }),
      ),
    );
    expect(screen.queryByText("No brands yet")).toBeNull();
    expect(screen.queryByText("No brands match")).toBeNull();
    expect(screen.getByText("Loading tracking liveness")).toBeTruthy();
    await act(async () => later.resolve(FIXTURE_LIST));
    expect(
      await screen.findByRole("table", { name: "Tracking liveness" }),
    ).toBeTruthy();
    expect(screen.queryByText("No brands yet")).toBeNull();
  });
});

const REF = "0b0f6c5e-3c0a-4d49-9f6a-2d1f4f7a9b10";

describe("TrackingLivenessPage: the admin error kit (#5710 E5)", () => {
  it("a refused Test every link reads as the server's refusal, with no Try again and no old Could not finish line", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessCatalogProbe.mockImplementation(() =>
      Promise.reject(httpFailure(403, "Only an Admin can test every link.")),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Test every link" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Only an Admin can test every link.");
    expect(screen.queryByText(/Could not finish\./)).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("a Test every link that got no clear answer says it may have been saved, and Try again sends it again", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessCatalogProbe
      .mockImplementationOnce(() =>
        Promise.reject(
          httpFailure(500, "Internal server error", { "x-request-id": REF }),
        ),
      )
      .mockResolvedValue({ run_id: "run-1" });
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Test every link" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/It may have been saved\./);
    expect(alert).toHaveTextContent("HTTP 500");
    expect(screen.getByText(`Ref: ${REF}`)).toBeTruthy();
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() =>
      expect(api.postTrackingLivenessCatalogProbe).toHaveBeenCalledTimes(2),
    );
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("a failed row test reads through the kit and Try again tests that same brand", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessProbe
      .mockImplementationOnce(() =>
        Promise.reject(httpFailure(500, "Internal server error")),
      )
      .mockResolvedValue(FIXTURE_LIST.data[0]);
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Test again Double A" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(/It may have been saved\./);
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    await waitFor(() =>
      expect(api.postTrackingLivenessProbe).toHaveBeenCalledTimes(2),
    );
    expect(api.postTrackingLivenessProbe.mock.calls.map(([id]) => id)).toEqual([
      "tl-paused-involve",
      "tl-paused-involve",
    ]);
  });

  it("a failed Sync stays in its dialog once, in the kit's words, and not again on the page", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessCatalogSync.mockImplementation(() =>
      Promise.reject(httpFailure(500, "Internal server error")),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Sync the Involve catalog" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Sync the Involve catalog?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Sync the Involve catalog" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /It may have been saved\./,
    );
    expect(screen.getAllByText(/It may have been saved\./)).toHaveLength(1);
    expect(screen.queryByText(/Could not finish\./)).toBeNull();
  });

  it("a failed Sync does not come back when the dialog is opened again", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessCatalogSync.mockImplementation(() =>
      Promise.reject(httpFailure(500, "Internal server error")),
    );
    renderPage();
    const open = await screen.findByRole("button", {
      name: "Sync the Involve catalog",
    });
    await user.click(open);
    const dialog = screen.getByRole("dialog", {
      name: "Sync the Involve catalog?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Sync the Involve catalog" }),
    );
    await within(dialog).findByRole("alert");
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await user.click(
      await screen.findByRole("button", { name: "Sync the Involve catalog" }),
    );
    expect(
      within(
        screen.getByRole("dialog", { name: "Sync the Involve catalog?" }),
      ).queryByRole("alert"),
    ).toBeNull();
  });

  it("a failed Re-link shows the kit's conflict under the compare, with Reload", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessRelink.mockImplementation(() =>
      Promise.reject(
        httpFailure(409, "The offer was changed by someone else."),
      ),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: /Re-link Lazada TH/i }),
    );
    await user.click(
      screen.getByRole("button", { name: "Re-link this brand" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The offer was changed by someone else.");
    expect(alert).toHaveTextContent("Someone changed it since you opened it.");
    expect(screen.queryByText(/Could not re-link\./)).toBeNull();
    expect(screen.queryByText(/Could not finish\./)).toBeNull();
    expect(
      kitActions(alert).getByRole("button", { name: "Reload" }),
    ).toBeTruthy();
  });

  it("a failed Show again stays in its dialog in the kit's words", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessUnhide.mockImplementation(() =>
      Promise.reject(httpFailure(403, "Only an Admin can show a brand again.")),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: /Show again Agoda/i }),
    );
    const dialog = screen.getByRole("dialog", { name: "Show Agoda again?" });
    await user.click(
      within(dialog).getByRole("checkbox", {
        name: /I opened this link myself/i,
      }),
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Show again" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Only an Admin can show a brand again.",
    );
    expect(screen.queryByText(/Could not finish\./)).toBeNull();
  });

  it("a failed Clear override stays in its dialog in the kit's words", async () => {
    const user = userEvent.setup();
    api.getTrackingLivenessList.mockResolvedValue(WITH_OVERRIDE);
    api.postTrackingLivenessClearOverride.mockImplementation(() =>
      Promise.reject(httpFailure(403, "Only a Super Admin can clear it.")),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Clear override Double A" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Clear the override on Double A?",
    });
    await user.click(
      within(dialog).getByRole("button", { name: "Clear override" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "Only a Super Admin can clear it.",
    );
  });

  it("a failed Override unhide shows the kit's no-answer words in its dialog", async () => {
    const user = userEvent.setup();
    api.postTrackingLivenessUnhide.mockImplementation(() =>
      Promise.reject(httpFailure(500, "Internal server error")),
    );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Override unhide Double A" }),
    );
    const dialog = screen.getByRole("dialog", {
      name: "Keep serving Double A?",
    });
    await user.type(
      within(dialog).getByRole("textbox", { name: "Reason" }),
      "Partner confirmed the link is live again",
    );
    await user.click(
      within(dialog).getByRole("button", { name: "Override unhide" }),
    );
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      /It may have been saved\./,
    );
  });

  it("a tracking job that ends failed still names its error code, as before", async () => {
    const user = userEvent.setup();
    api.getTrackingLivenessRun.mockResolvedValue({
      _id: "run-1",
      kind: "catalog_probe",
      status: "failed",
      total: 1,
      completed: 0,
      counts: {},
      error_code: "PARTNER_TIMEOUT",
      started_at: null,
      finished_at: null,
      progressed_at: null,
      actor_type: "admin",
      actor_label: "admin",
    });
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Test every link" }),
    );
    expect(
      await screen.findByText(/Could not finish\. PARTNER_TIMEOUT/),
    ).toBeTruthy();
  });

  it("a list that cannot load says so in the kit's read words, and Try again reads it again", async () => {
    const user = userEvent.setup();
    api.getTrackingLivenessList
      .mockImplementationOnce(() =>
        Promise.reject(httpFailure(503, "Service unavailable")),
      )
      .mockResolvedValue(FIXTURE_LIST);
    renderPage();
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load tracking liveness.");
    expect(alert).toHaveTextContent(
      "Could not load. The server had a problem.",
    );
    expect(alert).not.toHaveTextContent(/saved/i);
    await user.click(
      kitActions(alert).getByRole("button", { name: "Try again" }),
    );
    expect(
      await screen.findByRole("table", { name: "Tracking liveness" }),
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("a read that fails after the list loaded keeps the brands on the page under the line", async () => {
    const user = userEvent.setup();
    api.getTrackingLivenessList
      .mockResolvedValueOnce(FIXTURE_LIST)
      .mockImplementation(() =>
        Promise.reject(httpFailure(503, "Service unavailable")),
      );
    renderPage();
    await user.click(
      await screen.findByRole("button", { name: "Test again Double A" }),
    );
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Could not load tracking liveness.");
    expect(
      screen.getByRole("table", { name: "Tracking liveness" }),
    ).toBeTruthy();
    expect(screen.getByText("Double A")).toBeTruthy();
  });
});
