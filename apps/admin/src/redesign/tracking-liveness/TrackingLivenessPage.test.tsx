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

const api = vi.hoisted(() => ({
  getTrackingLivenessList: vi.fn(),
  getTrackingLivenessRun: vi.fn(),
  postTrackingLivenessCatalogProbe: vi.fn(),
  postTrackingLivenessCatalogSync: vi.fn(),
  postTrackingLivenessProbe: vi.fn(),
  postTrackingLivenessRelink: vi.fn(),
  postTrackingLivenessUnhide: vi.fn(),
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
  postTrackingLivenessClearOverride: vi.fn(),
  postTrackingLivenessProbe: api.postTrackingLivenessProbe,
  postTrackingLivenessRelink: api.postTrackingLivenessRelink,
  postTrackingLivenessRelinkScan: vi.fn(),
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
