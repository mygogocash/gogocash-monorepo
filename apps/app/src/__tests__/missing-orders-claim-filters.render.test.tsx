import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Same seams the sibling missing-orders render suites mock.
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: vi.fn(),
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => ({
    _id: "missing-orders-user",
    access_token: "missing-orders-user-token",
  }),
}));

// The claim list only mounts against a real backend.
vi.mock("@mobile/config/env", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@mobile/config/env")>();
  return {
    ...actual,
    getMobileEnv: () => ({
      ...actual.getMobileEnv(),
      accountDataSource: "backend",
      apiUrl: "https://api-staging.gogocash.co",
    }),
  };
});

import { CustomerMissingOrdersScreen } from "@mobile/screens/CustomerMissingOrdersScreen";
import { ToastProvider } from "@mobile/components/Toast";
import { getSharedMobileApiClient } from "@mobile/api/sharedClient";
import { webMissingOrdersPage } from "@mobile/design/webDesignParity";

const REVIEW_TAB = webMissingOrdersPage.sectionTabs.review;

const here = dirname(fileURLToPath(import.meta.url));
const screenSource = readFileSync(
  resolve(here, "../screens/CustomerMissingOrdersScreen.tsx"),
  "utf8",
);

function claim(index: number, status = "pending") {
  return {
    id: `claim-${index}`,
    merchantName: `Merchant ${index}`,
    orderId: `GC-2026-${String(index).padStart(4, "0")}`,
    orderAmount: 100 + index,
    currency: "THB",
    purchaseDate: "2026-07-15T00:00:00.000Z",
    remarks: "",
    status,
    submittedDate: "2026-07-16T00:00:00.000Z",
    resolvedAt: null,
  };
}

/** Every POST /offer/missing-order body the screen has sent, oldest first. */
let listBodies: Record<string, unknown>[];

/** What the next claim-list fetch answers with. */
let listResponse: {
  data: ReturnType<typeof claim>[];
  limit: number;
  page: number;
  total: number;
  totalPages: number;
};

function renderMissingOrders() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(
        ToastProvider,
        null,
        createElement(CustomerMissingOrdersScreen),
      ),
    ),
  );
}

/** Open "Under review", where the claim list and its toolbar live. */
async function openReviewTab() {
  renderMissingOrders();
  await waitFor(() => {
    expect(screen.getByRole("tab", { name: REVIEW_TAB })).toBeTruthy();
  });
  fireEvent.click(screen.getByRole("tab", { name: REVIEW_TAB }));
  await waitFor(() => {
    expect(listBodies.length).toBeGreaterThan(0);
  });
}

const lastListBody = () => listBodies[listBodies.length - 1];

beforeEach(() => {
  listBodies = [];
  listResponse = {
    data: [claim(1), claim(2, "rejected")],
    limit: 10,
    page: 1,
    total: 2,
    totalPages: 1,
  };
  vi.mocked(getSharedMobileApiClient).mockReset();
  vi.mocked(getSharedMobileApiClient).mockResolvedValue({
    get: vi.fn((path: string) =>
      path.startsWith("/offer/claim-brands")
        ? Promise.resolve({
            data: [{ id: "offer-shopee", brand: "Shopee", live: true }],
          })
        : Promise.resolve({ _id: "u1", provider: "phone" }),
    ),
    post: vi.fn((path: string, body: Record<string, unknown>) => {
      if (path === "/offer/missing-order") {
        listBodies.push(body);
        return Promise.resolve(listResponse);
      }
      return Promise.resolve({});
    }),
    postFormData: vi.fn(),
  } as never);
});

/*
 * Founder call 2026-08-14: the claim list gains the same Search / Date Range / Status
 * toolbar My Wallet carries.
 *
 * The wallet filters rows it already holds. This list cannot — the API paginates it — so
 * every one of these tests asserts on what was SENT TO THE SERVER. Filtering the fetched
 * page instead would search ten rows out of fifty-two and tell a member with twelve
 * rejected claims that they have none.
 */
describe("Missing Orders claim list > the filter toolbar", () => {
  it("toolbar > given the Under review tab > then search and both filter pills are there", async () => {
    await openReviewTab();

    expect(screen.getByPlaceholderText("Search")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Date Range/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Status/ })).toBeTruthy();
  });

  it("search > given text typed > then the API is asked for it", async () => {
    await openReviewTab();

    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "GC-2026-0002" },
    });

    await waitFor(() => {
      expect(lastListBody()).toMatchObject({ search: "GC-2026-0002" });
    });
  });

  it("#3115 > status > offers All statuses, Submitted, Reviewing, Confirmed and Rejected", async () => {
    await openReviewTab();

    fireEvent.click(screen.getByRole("button", { name: /Status/ }));

    for (const label of [
      "All statuses",
      "Submitted",
      "Reviewing",
      "Confirmed",
      "Rejected",
    ]) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "Pending" })).toBeNull();
    // "Under review" stays the section tab's name, but is no longer a status choice.
    expect(screen.queryByRole("button", { name: "Under review" })).toBeNull();
  });

  it("status > given Rejected picked > then the API is asked for that status", async () => {
    await openReviewTab();

    fireEvent.click(screen.getByRole("button", { name: /Status/ }));
    fireEvent.click(screen.getByRole("button", { name: "Rejected" }));

    await waitFor(() => {
      expect(lastListBody()).toMatchObject({ status: "rejected" });
    });
  });

  it("#3115 > status > given Reviewing picked > then the API is asked for claims sent to the partner", async () => {
    await openReviewTab();

    fireEvent.click(screen.getByRole("button", { name: /Status/ }));
    fireEvent.click(screen.getByRole("button", { name: "Reviewing" }));

    await waitFor(() => {
      expect(lastListBody()).toMatchObject({ status: "under_review" });
    });
  });

  it('status > given "All statuses" picked > then no status is sent at all', async () => {
    await openReviewTab();

    fireEvent.click(screen.getByRole("button", { name: /Status/ }));
    fireEvent.click(screen.getByRole("button", { name: "Rejected" }));
    await waitFor(() => {
      expect(lastListBody()).toMatchObject({ status: "rejected" });
    });

    fireEvent.click(screen.getByRole("button", { name: /Rejected/ }));
    fireEvent.click(screen.getByRole("button", { name: "All statuses" }));

    // Not `status: "all"` — the API would compare that against the four real statuses,
    // match nothing, and return an empty list that looks like a real answer.
    await waitFor(() => {
      expect(lastListBody()).not.toHaveProperty("status");
    });
  });

  it("date range > given Last 30 days picked > then a dateFrom bound is sent", async () => {
    await openReviewTab();

    fireEvent.click(screen.getByRole("button", { name: /Date Range/ }));
    fireEvent.click(screen.getByRole("button", { name: "Last 30 days" }));

    await waitFor(() => {
      expect(lastListBody()).toHaveProperty("dateFrom");
    });
    // A bare date, matching what the API parses — not an ISO timestamp.
    expect(String(lastListBody().dateFrom)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  it("empty > given filters that match nothing > then it says so instead of showing the first-claim message", async () => {
    await openReviewTab();
    listResponse = { data: [], limit: 10, page: 1, total: 0, totalPages: 0 };

    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "no-such-order" },
    });

    // "No claims yet" would be a lie to a member who has fifty-two and mistyped a search.
    await waitFor(() => {
      expect(screen.getByText(/No claims match/i)).toBeTruthy();
    });
  });
});

describe("Missing Orders claim list > paging", () => {
  it("one page > given every claim fits > then no page buttons are rendered", async () => {
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByText("Merchant 1")).toBeTruthy();
    });
    expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
  });

  it("many pages > given the API reports more > then the member can reach page 2", async () => {
    listResponse = {
      data: Array.from({ length: 10 }, (_, index) => claim(index + 1)),
      limit: 10,
      page: 1,
      total: 52,
      totalPages: 6,
    };
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Next page" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));

    // Page 2 must come FROM THE API. Slicing locally would page through the ten rows
    // already fetched and never reach claims 11-52.
    await waitFor(() => {
      expect(lastListBody()).toMatchObject({ page: 2 });
    });
  });

  it("total > given 52 claims > then the count is shown rather than implied", async () => {
    listResponse = {
      data: Array.from({ length: 10 }, (_, index) => claim(index + 1)),
      limit: 10,
      page: 1,
      total: 52,
      totalPages: 6,
    };
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByText(/52/)).toBeTruthy();
    });
  });

  it("filter change > given the member is on page 2 > then the next filter starts from page 1", async () => {
    listResponse = {
      data: Array.from({ length: 10 }, (_, index) => claim(index + 1)),
      limit: 10,
      page: 1,
      total: 52,
      totalPages: 6,
    };
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Next page" })).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Next page" }));
    await waitFor(() => {
      expect(lastListBody()).toMatchObject({ page: 2 });
    });

    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "Merchant" },
    });

    // Otherwise a search matching four claims is requested at page 2 and comes back
    // empty — the member sees nothing and assumes the search found nothing.
    await waitFor(() => {
      expect(lastListBody()).toMatchObject({ page: 1, search: "Merchant" });
    });
  });
});

/*
 * Founder call 2026-08-14: the claim history loses its own card.
 *
 * It sat in a bordered, padded panel INSIDE the page sheet — a card within a card, which
 * is the one shape the sub-page layout does not use anywhere else.
 */
describe("Missing Orders claim list > no card around the list", () => {
  it("panel > draws no border, fill or padding of its own", () => {
    const match = screenSource.match(
      /\n(\s*)claimHistoryPanel: \{([\s\S]*?)\n\1\},/,
    );
    expect(match).toBeTruthy();
    const body = match![2];

    for (const declaration of [
      "borderWidth",
      "borderColor",
      "backgroundColor",
      "padding:",
    ]) {
      expect(body).not.toContain(declaration);
    }
  });
});

// #1864 — the claim list's no-results state carries a clear-filters reset (the
// bar owns no filter state, so the reset closure lives with the screen's four
// filter states), and the raw English the route states used to pass verbatim
// is tc()-wrapped so the existing Thai (missingOrderNoClaimsMatch/-Body) stops
// being dead weight in the catalog.
describe("Missing Orders claim list > clearing filters from no-results (#1864)", () => {
  it("clear filters > resets search, status and date and re-asks the API unfiltered", async () => {
    await openReviewTab();
    listResponse = { data: [], limit: 10, page: 1, total: 0, totalPages: 0 };

    fireEvent.change(screen.getByPlaceholderText("Search"), {
      target: { value: "no-such-order" },
    });
    await waitFor(() => {
      expect(screen.getByText(/No claims match/i)).toBeTruthy();
    });

    listResponse = {
      data: [claim(1), claim(2, "rejected")],
      limit: 10,
      page: 1,
      total: 2,
      totalPages: 1,
    };
    fireEvent.click(screen.getByText("Clear filters"));

    await waitFor(() => {
      const body = lastListBody();
      // The list request always carries `search` (empty means unfiltered); status
      // and dateFrom are omitted entirely when nothing narrows the list.
      expect(body.search).toBe("");
      expect(body).not.toHaveProperty("status");
      expect(body).not.toHaveProperty("dateFrom");
    });
    await waitFor(() => {
      expect(screen.getByText("Merchant 1")).toBeTruthy();
    });
  });

  it("zero-state > given no claims and no filters > shows the first-claim invitation, without a reset", async () => {
    listResponse = { data: [], limit: 10, page: 1, total: 0, totalPages: 0 };
    await openReviewTab();

    await waitFor(() => {
      expect(screen.getByText("No missing conversions yet")).toBeTruthy();
    });
    expect(
      screen.getByText(
        "Claims you submit will appear here with their review status.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText("Clear filters")).toBeNull();
  });

  it("route-state copy > every literal is tc()-wrapped so the authored Thai resolves", () => {
    // The shared CustomerRouteState renders title/body verbatim; raw English
    // here bypasses the catalog even when the Thai already exists (th
    // missingOrderNoClaimsMatch/-Body were authored and never wired).
    expect(screenSource).toContain('tc("No claims match")');
    expect(screenSource).toContain(
      'tc("Try a different word, status or date range.")',
    );
    expect(screenSource).toContain('tc("No missing conversions yet")');
    expect(screenSource).toContain(
      'tc("Claims you submit will appear here with their review status.")',
    );
    expect(screenSource).toContain('tc("We could not load missing conversions")');
    expect(screenSource).toContain('tc("Loading missing conversions")');
  });
});
