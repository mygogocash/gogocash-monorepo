// @vitest-environment happy-dom
/**
 * User tracking links redesign (#4228): one render test per drawn state 1A–1E,
 * plus viewer permission (no edit) and refused load words.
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

import TrackingLinksPage from "./TrackingLinksPage";
import {
  FIXTURE_LOAD_ERROR,
  FIXTURE_TRACKING_LINKS,
} from "./trackingLinksFixtures";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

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
