import { createElement, type ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  session: {
    _id: "64b7f0c2a1b2c3d4e5f60718",
    access_token: "backend-token",
  } as Record<string, string> | null,
}));

vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

vi.mock("@mobile/api/sharedClient", () => ({
  getSharedMobileApiClient: async () => ({
    delete: vi.fn(),
    get: mocks.get,
    patch: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
  }),
  resetSharedMobileApiClientForTests: () => {},
}));

vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => mocks.session,
}));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api-staging.gogocash.co",
  }),
}));

import { CustomerActivityScreen } from "@mobile/screens/CustomerActivityScreen";

function page(overrides: Record<string, unknown> = {}) {
  return {
    page: 1,
    limit: 20,
    total: 1,
    totalPages: 1,
    data: [
      {
        id: "row-1",
        eventKey: "cashback.confirmed",
        category: "money",
        title: "25.00 USDT cashback is confirmed",
        body: "Good news — 25.00 USDT cashback from Lazada is confirmed.",
        locale: "en",
        occurredAt: "2026-09-01T10:00:00.000Z",
        path: "/wallet",
      },
    ],
    ...overrides,
  };
}

function renderScreen() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(CustomerActivityScreen) as ReactNode,
    ),
  );
}

describe("CustomerActivityScreen (#2302)", () => {
  beforeEach(() => {
    mocks.get.mockReset();
    mocks.session = {
      _id: "64b7f0c2a1b2c3d4e5f60718",
      access_token: "backend-token",
    };
  });

  it("given a page of rows > then it asks the member-scoped endpoint", async () => {
    mocks.get.mockResolvedValue(page());

    renderScreen();

    await waitFor(() => expect(mocks.get).toHaveBeenCalled());
    // No id in the path: the API takes the subject from the token.
    expect(mocks.get.mock.calls[0][0]).toBe(
      "/notifications/activity?page=1&limit=20&locale=en",
    );
    // Pins the response to the session that asked, so an account switch
    // mid-flight cannot render another member's money under this name.
    expect(mocks.get.mock.calls[0][1]).toMatchObject({
      expectedSessionIdentity: expect.anything(),
    });
  });

  it("given server copy > then it renders VERBATIM, not through the translator", async () => {
    // A Thai sentence from the API must survive untouched. If the screen ran it
    // through `tc()`, the English-value lookup would miss (or worse, collide)
    // and the row would change language mid-list.
    const thai = "ยืนยันแคชแบ็ก 25.00 USDT แล้ว";
    mocks.get.mockResolvedValue(
      page({
        data: [
          {
            ...page().data[0],
            title: thai,
            body: "ข่าวดี — แคชแบ็ก 25.00 USDT จาก Lazada ได้รับการยืนยันแล้ว",
            locale: "th",
          },
        ],
      }),
    );

    renderScreen();

    await waitFor(() => expect(screen.getByText(thai)).toBeTruthy());
  });

  it("given a long body > then it is rendered whole, not clipped to two lines", async () => {
    // A rejected withdrawal's body carries the reason, "your balance has not
    // been reduced", and the reference. /wallet shows a rejected COUNT, not
    // this text, so a clamp here loses it for good — and the member this
    // screen exists for is the one who turned email and push off.
    const body =
      "Your withdrawal of 500.00 THB was not completed. Reason: Bank account name did not match. Your balance has not been reduced. You can request the withdrawal again. Reference: WD-10293";
    mocks.get.mockResolvedValue(
      page({
        data: [
          {
            ...page().data[0],
            eventKey: "withdrawal.rejected",
            title: "Your 500.00 THB withdrawal was not completed",
            body,
          },
        ],
      }),
    );

    renderScreen();

    const row = await screen.findByTestId("activity-row-withdrawal.rejected");
    // The whole sentence is in the tree, and nothing caps how much of it shows.
    expect(row.textContent).toContain("Your balance has not been reduced.");
    expect(row.textContent).toContain("Reference: WD-10293");
    // textContent alone cannot see a clamp — CSS truncation is visual, the text
    // stays in the DOM. react-native-web compiles `numberOfLines` into a
    // `-webkit-box-orient` utility class, so that class IS the clamp.
    const clamped = Array.from(row.querySelectorAll<HTMLElement>("*")).filter(
      (node) => /\br-WebkitBoxOrient-/.test(node.className),
    );
    expect(clamped.map((node) => node.textContent)).toEqual([]);
  });

  it("given a row > then it links to the destination the API chose", async () => {
    mocks.get.mockResolvedValue(page());

    renderScreen();

    const row = await screen.findByTestId("activity-row-cashback.confirmed");
    const link = row.closest("a") ?? row.querySelector("a");
    expect((link as HTMLAnchorElement | null)?.getAttribute("href")).toBe(
      "/wallet",
    );
  });

  it("given no rows > then it shows the ticket's empty state", async () => {
    mocks.get.mockResolvedValue(page({ data: [], total: 0, totalPages: 0 }));

    renderScreen();

    const empty = await screen.findByTestId("activity-empty");
    expect(empty.textContent).toContain("Nothing yet.");
    expect(empty.textContent).toContain(
      "Shop with cashback on to see activity here.",
    );
  });

  it("given an empty list > then Missing Orders is still reachable", async () => {
    // The helper link is not a row, so it survives the empty state — a member
    // with no activity is exactly the one asking where their order went.
    mocks.get.mockResolvedValue(page({ data: [], total: 0, totalPages: 0 }));

    renderScreen();

    const helper = await screen.findByTestId("activity-missing-orders-link");
    const link = helper.closest("a") ?? helper.querySelector("a");
    expect((link as HTMLAnchorElement | null)?.getAttribute("href")).toBe(
      "/missing-orders",
    );
  });

  it("given one page > then no pager is drawn", async () => {
    mocks.get.mockResolvedValue(page({ total: 3, totalPages: 1 }));

    renderScreen();

    await screen.findByTestId("activity-row-cashback.confirmed");
    expect(screen.queryByTestId("activity-pagination-bottom")).toBeNull();
  });

  it("given more than one page > then the pager is drawn", async () => {
    mocks.get.mockResolvedValue(page({ total: 60, totalPages: 3 }));

    renderScreen();

    await screen.findByTestId("activity-row-cashback.confirmed");
    await waitFor(() =>
      expect(screen.getByRole("toolbar")).toBeTruthy(),
    );
  });

  it("given the request fails > then it offers a retry rather than an empty list", async () => {
    // An error rendered as "Nothing yet." would tell a member who has fifty
    // withdrawals that they have none.
    mocks.get.mockRejectedValue(new Error("network down"));

    renderScreen();

    const error = await screen.findByTestId("activity-error");
    expect(error.textContent).toContain("We could not load your activity.");
    expect(screen.queryByTestId("activity-empty")).toBeNull();
  });
});
