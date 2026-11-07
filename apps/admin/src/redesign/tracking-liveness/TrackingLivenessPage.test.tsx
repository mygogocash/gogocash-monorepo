// @vitest-environment happy-dom
/**
 * Tracking liveness redesign (#4230): one render test per drawn state 1A–1F.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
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
  useSearchParams: () => new URLSearchParams(),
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

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <TrackingLivenessPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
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
    api.postTrackingLivenessRelinkScan.mockRejectedValue({
      data: { message: "A scan is already running." },
    });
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
    api.postTrackingLivenessUnhide.mockRejectedValue({
      data: { message: "Only a Super Admin can override." },
    });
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
