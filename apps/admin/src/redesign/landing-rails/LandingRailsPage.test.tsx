// @vitest-environment happy-dom
/**
 * Landing rails redesign (#4219): boards 1A–1F plus permission gate.
 */
import React from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import {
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
  fetchLandingRails: vi.fn(),
  saveLandingRails: vi.fn(),
}));

const offers = vi.hoisted(() => ({
  fetchOffersList: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "admin" as string,
  denied: new Set<string>(),
}));

vi.mock("./landingRailsApi", () => ({
  fetchLandingRails: api.fetchLandingRails,
  saveLandingRails: api.saveLandingRails,
}));

vi.mock("@/lib/query/offersQueries", () => ({
  offersListQueryKey: (query: unknown) => ["offers", "list", query],
  fetchOffersList: offers.fetchOffersList,
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: {
        email:
          perms.role === "viewer" ? "analyst@gogocash.co" : "admin@gogocash.co",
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
    countrySet: "all",
  }),
}));

vi.mock("@/hooks/useLiveMarketFilterOptions", () => ({
  useLiveMarketFilterOptions: () => ({
    countries: [],
    options: [
      { value: "TH", label: "Thailand" },
      { value: "VN", label: "Vietnam" },
    ],
    loading: false,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams("tab=landing-rails&market=TH"),
}));

vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: React.ComponentProps<"a">) => (
    <a href={String(href)} {...props}>
      {children}
    </a>
  ),
}));

import LandingRailsPage from "./LandingRailsPage";
import { FIXTURE_EMPTY, FIXTURE_RESPONSE } from "./landingRailsFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <LandingRailsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  perms.role = "admin";
  perms.denied.clear();
  api.fetchLandingRails.mockResolvedValue({ ...FIXTURE_RESPONSE });
  api.saveLandingRails.mockResolvedValue({
    success: true,
    rails: FIXTURE_RESPONSE.rails,
  });
  offers.fetchOffersList.mockResolvedValue({
    data: FIXTURE_RESPONSE.items,
    total: FIXTURE_RESPONSE.items.length,
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("LandingRailsPage: drawn states", () => {
  it("1A Landing rails", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("🔥 Hot deals")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Landing rails" }),
    ).toBeTruthy();
    expect(screen.getByText("✈️ Travel")).toBeTruthy();
    expect(screen.getByText("💄 Beauty")).toBeTruthy();
    expect(screen.getByText("See all → /brand")).toBeTruthy();
    expect(screen.getByText("6 brands")).toBeTruthy();
    // The count is read from its text. A name on the logo row's div (no
    // role) is never read out (axe aria-prohibited-attr, #5728 review L2).
    expect(
      document.querySelectorAll("div[aria-label]:not([role])").length,
    ).toBe(0);
    expect(screen.getAllByText("On").length).toBeGreaterThan(0);
    expect(screen.getByText("Off")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a rail" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Edit 🔥 Hot deals" }),
    ).toBeTruthy();
  });

  it("1B A rail on edit mode", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit 🔥 Hot deals" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit 🔥 Hot deals" }));
    const panel = screen.getByRole("dialog", { name: "🔥 Hot deals" });
    expect(panel.className).toContain("w-[440px]");
    expect(within(panel).getByLabelText("Title members see")).toHaveValue(
      "Hot deals",
    );
    expect(within(panel).getByLabelText("Emoji")).toHaveValue("🔥");
    expect(within(panel).getByLabelText("See all link")).toHaveValue("/brand");
    expect(within(panel).getByLabelText("Card style")).toHaveValue(
      "brandLogoBadge",
    );
    expect(within(panel).getByRole("switch", { name: "On" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(
      within(panel).getByRole("button", { name: "Remove rail" }),
    ).toBeTruthy();
    expect(
      within(panel).getByText(/one order for phone and computer/i),
    ).toBeTruthy();
  });

  it("1C Remove a rail", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit 💄 Beauty" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit 💄 Beauty" }));
    await user.click(screen.getByRole("button", { name: "Remove rail" }));
    expect(
      screen.getByRole("heading", { name: "Remove 💄 Beauty?" }),
    ).toBeTruthy();
    expect(screen.getByText(/Its brands stay in the app/i)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove 💄 Beauty" }));
    await waitFor(() => {
      expect(screen.queryByText("💄 Beauty")).toBeNull();
    });
    expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
  });

  it("1D Unsaved changes", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit ✈️ Travel" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit ✈️ Travel" }));
    const title = screen.getByLabelText("Title members see");
    await user.clear(title);
    await user.type(title, "Trips");
    expect(screen.getByLabelText("Unsaved changes")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Save rails for Thailand" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Discard" })).toBeTruthy();
  });

  it("1E Saved", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit ✈️ Travel" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit ✈️ Travel" }));
    await user.type(screen.getByLabelText("Title members see"), "!");
    await user.click(
      screen.getByRole("button", { name: "Save rails for Thailand" }),
    );
    await waitFor(() => {
      expect(
        screen.getByText("Saved landing rails for Thailand."),
      ).toBeTruthy();
    });
    expect(api.saveLandingRails).toHaveBeenCalled();
    const payload = api.saveLandingRails.mock.calls[0][0];
    const travel = payload.rails.find(
      (rail: { railId: string }) => rail.railId === "travel",
    );
    expect(travel.brandsDesktop).toEqual(travel.brandsMobile);
  });

  it("1F No rails yet", async () => {
    api.fetchLandingRails.mockResolvedValue({ ...FIXTURE_EMPTY });
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("No rails yet")).toBeTruthy();
    });
    expect(
      screen.getAllByRole("button", { name: "Add a rail" }).length,
    ).toBeGreaterThan(0);
  });
});

describe("LandingRailsPage: permissions and edges", () => {
  it("viewer without brands:manage sees no edit controls", async () => {
    perms.role = "viewer";
    perms.denied.add("brands:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("🔥 Hot deals")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Add a rail" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Edit 🔥 Hot deals" }),
    ).toBeNull();
  });

  it("Esc closes the edit panel", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Edit 🔥 Hot deals" }),
      ).toBeTruthy();
    });
    await user.click(screen.getByRole("button", { name: "Edit 🔥 Hot deals" }));
    expect(screen.getByRole("dialog", { name: "🔥 Hot deals" })).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByRole("dialog", { name: "🔥 Hot deals" })).toBeNull();
    });
  });
});
