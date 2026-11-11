// @vitest-environment happy-dom
/**
 * Stuck tracking links redesign (#4229): one render test per drawn state 1A–1F,
 * plus viewer permission and server refusal words.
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

import {
  FIXTURE_CLEAR_PARTIAL,
  FIXTURE_STUCK_ROWS,
} from "./stuckLinksFixtures";

const api = vi.hoisted(() => ({
  getStuckReservationRows: vi.fn(),
  clearStuckReservationRows: vi.fn(),
}));

const perms = vi.hoisted(() => ({
  role: "super_admin" as string,
  canMutateGlobal: true,
  denied: new Set<string>(),
}));

vi.mock("@/lib/api/adminV2ConversionsPartnersApi", () => ({
  getStuckReservationRows: api.getStuckReservationRows,
  clearStuckReservationRows: api.clearStuckReservationRows,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (permission: string) => !perms.denied.has(permission),
    canMutateGlobal: perms.canMutateGlobal,
    apiRole: perms.role === "viewer" ? "viewer" : "superadmin",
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

import { address, startAt } from "../testing/addressHistory";
import { stubPhoneWidth, unstubPhoneWidth } from "../testing/narrowViewport";
import { cardHeadings, cardNamed, cardParts } from "../testing/stackedCards";
import StuckLinksPage from "./StuckLinksPage";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

function renderPage() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <StuckLinksPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  startAt("/stuck-reservations");
  perms.role = "super_admin";
  perms.canMutateGlobal = true;
  perms.denied.clear();
  api.getStuckReservationRows.mockResolvedValue({ rows: FIXTURE_STUCK_ROWS });
  api.clearStuckReservationRows.mockResolvedValue(FIXTURE_CLEAR_PARTIAL);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("StuckLinksPage: drawn states (#4229)", () => {
  it("1A Stuck tracking links", async () => {
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Offer 5005 · merchant 103851")).toBeTruthy();
    });
    expect(
      screen.getByRole("heading", { level: 1, name: "Stuck tracking links" }),
    ).toBeTruthy();
    expect(screen.getByText("Stuck now")).toBeTruthy();
    expect(screen.getByText("Can be cleared")).toBeTruthy();
    expect(screen.getByText("Need a closer look")).toBeTruthy();
    // Stuck-now total frame shows the count.
    expect(
      screen.getByRole("button", {
        name: "Clear the 2 that can be cleared",
      }),
    ).toBeTruthy();
    expect(screen.getByText("Stuck for 152 hours")).toBeTruthy();
    // D3 (#3667): the row sends no username, so the kit cell's user ID
    // alone, once, with Copy user ID.
    expect(screen.getAllByText("68f0aa111111111111111111")).toHaveLength(1);
    const memberCell = screen
      .getByText("68f0aa111111111111111111")
      .closest("[role='cell']") as HTMLElement;
    expect(
      within(memberCell).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: /^Copy user ID ./ }),
    ).toBeNull();
    // Longest stuck first.
    const shops = screen
      .getAllByText(/Offer \d+/)
      .map((node) => node.textContent);
    expect(shops[0]).toContain("5005");
  });

  it("1B Confirm", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: "Clear the 2 that can be cleared",
        }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", {
        name: "Clear the 2 that can be cleared",
      }),
    );
    expect(
      await screen.findByRole("heading", {
        name: "Clear the 2 that can be cleared?",
      }),
    ).toBeTruthy();
    expect(
      screen.getByText(/The 2 members can try opening the shop again/),
    ).toBeTruthy();
  });

  it("1C Result lists cleared and refused", async () => {
    const user = userEvent.setup();
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: "Clear the 2 that can be cleared",
        }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", {
        name: "Clear the 2 that can be cleared",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    await user.click(
      within(dialog).getByRole("button", {
        name: "Clear the 2 that can be cleared",
      }),
    );
    await waitFor(() => {
      expect(screen.getByText("Clear finished")).toBeTruthy();
    });
    expect(screen.getByText(/Cleared 1 link; 1 refused/)).toBeTruthy();
    expect(screen.getByText(/rsv_clearable_short/)).toBeTruthy();
    expect(screen.getByText(/second one/)).toBeTruthy();
  });

  it("1D Nothing stuck", async () => {
    api.getStuckReservationRows.mockResolvedValue({ rows: [] });
    renderPage();
    expect(await screen.findByText("Nothing stuck")).toBeTruthy();
    expect(
      screen.getByText("Members are getting links normally."),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Clear the/ })).toBeNull();
  });

  it("1E Loading", () => {
    api.getStuckReservationRows.mockReturnValue(new Promise(() => undefined));
    renderPage();
    expect(screen.getByText("Loading stuck tracking links")).toBeTruthy();
  });

  it("1F Could not load", async () => {
    api.getStuckReservationRows.mockRejectedValue(
      Object.assign(new Error("mongo down"), { response: { status: 500 } }),
    );
    renderPage();
    expect(
      await screen.findByText(/Could not load stuck tracking links/),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: /Try again/i })).toBeTruthy();
  });
});

describe("StuckLinksPage: permissions", () => {
  it("viewer analyst@gogocash.co sees no Clear controls", async () => {
    perms.role = "viewer";
    perms.denied.add("adminUsers:manage");
    renderPage();
    await waitFor(() => {
      expect(screen.getByText("Offer 5005 · merchant 103851")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: /^Clear$/ })).toBeNull();
    expect(screen.queryByRole("button", { name: /Clear the/ })).toBeNull();
  });

  it("shows the server refusal words when clear is refused", async () => {
    const user = userEvent.setup();
    api.clearStuckReservationRows.mockRejectedValue(
      Object.assign(new Error("You don't have permission to do that."), {
        response: {
          status: 403,
          data: { message: "You don't have permission to do that." },
        },
      }),
    );
    renderPage();
    await waitFor(() => {
      expect(
        screen.getByRole("button", {
          name: "Clear the 2 that can be cleared",
        }),
      ).toBeTruthy();
    });
    await user.click(
      screen.getByRole("button", {
        name: "Clear the 2 that can be cleared",
      }),
    );
    const dialog = await screen.findByRole("dialog");
    const confirms = within(dialog).getAllByRole("button", {
      name: "Clear the 2 that can be cleared",
    });
    await user.click(confirms[confirms.length - 1]!);
    expect(
      await within(dialog).findByText(/permission to do that/i),
    ).toBeTruthy();
  });
});

describe("StuckLinksPage: stacked cards below 768px (#5707 S12)", () => {
  afterEach(unstubPhoneWidth);

  it("at 390px > each stuck link is a card headed by its ID, longest stuck first, with shop, member and whether it can be cleared as its facts, and Clear in its action group, and no table", async () => {
    stubPhoneWidth(390);
    const { container } = renderPage();
    await screen.findByRole("list", { name: "Stuck tracking links" });
    expect(screen.queryByRole("table")).toBeNull();
    expect(cardHeadings(container, "Stuck tracking links")).toEqual([
      "Stuck link rsv_longest",
      "Stuck link rsv_review",
      "Stuck link rsv_clearable_short",
      "Stuck link rsv_partner_answered",
    ]);
    const card = cardParts(
      cardNamed(container, "Stuck tracking links", "Stuck link rsv_longest"),
    );
    // No h2 sits between the page's h1 and the list, so the cards are h2.
    expect(card.level).toBe(2);
    expect(card.status).toBeNull();
    expect(card.facts).toEqual(["Shop", "Member", "Can it be cleared"]);
    expect(card.fact("Shop").textContent).toContain("Stuck for 152 hours");
    expect(card.more).toEqual([]);
    expect(card.action("Clear")).toBeEnabled();
    const blocked = cardParts(
      cardNamed(container, "Stuck tracking links", "Stuck link rsv_review"),
    );
    expect(blocked.action("Clear")).toBeDisabled();
  });

  it("at 390px > a viewer's cards carry no Clear button and no action group", async () => {
    stubPhoneWidth(390);
    perms.role = "viewer";
    perms.denied.add("brands:manage");
    const { container } = renderPage();
    const list = await screen.findByRole("list", {
      name: "Stuck tracking links",
    });
    expect(within(list).queryByRole("button", { name: "Clear" })).toBeNull();
    expect(within(list).getAllByRole("listitem")).toHaveLength(4);
    const card = cardParts(
      cardNamed(container, "Stuck tracking links", "Stuck link rsv_longest"),
    );
    expect(card.facts).toEqual(["Shop", "Member", "Can it be cleared"]);
    expect(card.actions).toBeNull();
  });

  it("at 1280px > the table, not cards", async () => {
    stubPhoneWidth(1280);
    renderPage();
    expect(
      await screen.findByRole("table", { name: "Stuck tracking links" }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("list", { name: "Stuck tracking links" }),
    ).toBeNull();
  });
});

function frameButton(name: RegExp) {
  return screen.getByRole("button", { name });
}

/**
 * The frame filter lives in the address (#5707 S13). Pressing a frame
 * rewrites this history entry. There is no pager and no open record: Clear
 * confirms in place and does not write a reservation id.
 */
describe("Stuck links: the frame in the address (#5707 S13)", () => {
  it("a deep link to review shows only links that need a closer look", async () => {
    startAt("/stuck-reservations?frame=review");
    renderPage();
    expect(await screen.findByText("Offer 4883 · merchant 90122")).toBeTruthy();
    expect(screen.getByText("Offer 3200 · merchant 77001")).toBeTruthy();
    expect(screen.queryByText("Offer 5005 · merchant 103851")).toBeNull();
    expect(screen.queryByText("Offer 4101 · merchant 55001")).toBeNull();
    expect(
      frameButton(/^Need a closer look/).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(address()).toBe("/stuck-reservations?frame=review");
  });

  it("pressing a frame rewrites the current entry, and pressing it again clears it", async () => {
    renderPage();
    await screen.findByText("Offer 5005 · merchant 103851");
    const before = window.history.length;
    fireEvent.click(frameButton(/^Can be cleared/));
    expect(address()).toBe("/stuck-reservations?frame=clearable");
    expect(screen.queryByText("Offer 4883 · merchant 90122")).toBeNull();
    expect(screen.getByText("Offer 5005 · merchant 103851")).toBeTruthy();
    fireEvent.click(frameButton(/^Can be cleared/));
    expect(address()).toBe("/stuck-reservations");
    expect(screen.getByText("Offer 4883 · merchant 90122")).toBeTruthy();
    expect(window.history.length).toBe(before);
  });

  it("an unknown frame, and the stuck key, read as every link and leave the address", async () => {
    startAt("/stuck-reservations?frame=stuck");
    renderPage();
    expect(
      await screen.findByText("Offer 5005 · merchant 103851"),
    ).toBeTruthy();
    expect(screen.getByText("Offer 4883 · merchant 90122")).toBeTruthy();
    await waitFor(() => expect(address()).toBe("/stuck-reservations"));

    cleanup();
    startAt("/stuck-reservations?frame=nope");
    renderPage();
    expect(await screen.findByText("Offer 4101 · merchant 55001")).toBeTruthy();
    await waitFor(() => expect(address()).toBe("/stuck-reservations"));
  });

  it("Clear filters on an empty frame rewrites this entry back to every link", async () => {
    api.getStuckReservationRows.mockResolvedValue({
      rows: FIXTURE_STUCK_ROWS.filter((row) => !row.clearable),
    });
    startAt("/stuck-reservations?frame=clearable");
    renderPage();
    expect(
      await screen.findByRole("button", { name: "Clear filters" }),
    ).toBeTruthy();
    expect(screen.queryByText("Offer 4883 · merchant 90122")).toBeNull();
    const before = window.history.length;
    fireEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(address()).toBe("/stuck-reservations");
    expect(screen.getByText("Offer 4883 · merchant 90122")).toBeTruthy();
    expect(window.history.length).toBe(before);
  });

  it("confirming a clear does not write the reservation into the address", async () => {
    renderPage();
    await screen.findByText("Offer 5005 · merchant 103851");
    const before = window.history.length;
    fireEvent.click(screen.getAllByRole("button", { name: "Clear" })[0]!);
    expect(screen.getByRole("dialog")).toBeTruthy();
    expect(address()).toBe("/stuck-reservations");
    expect(window.history.length).toBe(before);
  });
});
