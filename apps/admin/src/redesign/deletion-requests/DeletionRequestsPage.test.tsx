// @vitest-environment happy-dom
/**
 * Deletion requests (founder, 10 Dec 2026): one render test per state the
 * page draws, and each request one link away from its review.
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
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccountDeletionRequestsPage } from "@/lib/api/accountDeletionRequestsApi";

const api = vi.hoisted(() => ({ listAccountDeletionRequests: vi.fn() }));

vi.mock("@/lib/api/accountDeletionRequestsApi", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("@/lib/api/accountDeletionRequestsApi")
  >()),
  listAccountDeletionRequests: api.listAccountDeletionRequests,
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

import { DeletionRequestsNotOnServerError } from "@/lib/api/accountDeletionRequestsApi";
import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

import { startAt } from "../testing/addressHistory";
import DeletionRequestsPage from "./DeletionRequestsPage";
import { reviewHref } from "./deletionRequestsModel";

const NOW = Date.parse("2026-12-10T05:00:00.000Z");

function answer(
  rows: AccountDeletionRequestsPage["data"],
  extra: Partial<AccountDeletionRequestsPage> = {},
): AccountDeletionRequestsPage {
  return {
    data: rows,
    pagination: {
      page: 1,
      limit: 25,
      total: rows.length,
      totalPages: rows.length ? 1 : 0,
    },
    truncated: false,
    ...extra,
  };
}

/**
 * The notice a cut list shows. The test that expects it and the tests that
 * expect none share this one pattern, so a change to the copy cannot leave a
 * "none" check passing on words the page no longer says (review r4 on #8892,
 * L1).
 */
function cutNotice(total?: number): RegExp {
  return new RegExp(`More than ${total ?? "\\d+"} members are waiting`);
}

const OVERDUE = {
  _id: "u3",
  username: "anna_lee_3",
  email: "anna_lee_3@example.com",
  market: "TH",
  deletion_requested_at: "2026-10-28T05:00:00.000Z",
  deletion_scheduled_for: "2026-11-27T05:00:00.000Z",
};
const NEXT_WEEK = {
  _id: "u5",
  username: null,
  email: "only_email@example.com",
  market: null,
  deletion_requested_at: "2026-11-15T05:00:00.000Z",
  deletion_scheduled_for: "2026-12-15T05:00:00.000Z",
};

function renderPage() {
  return render(
    <QueryClientProvider client={makeTestQueryClient()}>
      <DeletionRequestsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  startAt("/users/deletion-requests");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  api.listAccountDeletionRequests.mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("DeletionRequestsPage", () => {
  it("lists each request, soonest first as served, with its review one link away", async () => {
    api.listAccountDeletionRequests.mockResolvedValue(
      answer([OVERDUE, NEXT_WEEK]),
    );

    renderPage();

    const table = await screen.findByRole("table", {
      name: "Deletion requests",
    });
    expect(
      screen.getByRole("heading", { level: 1, name: /Deletion requests/ }),
    ).toBeTruthy();
    // Review r1 on #8892, L2: a Super Admin's deletion is listed too.
    expect(
      screen.getByText(/asked for in the app or started by a Super Admin/),
    ).toBeTruthy();
    expect(screen.getByText("2 requests")).toBeTruthy();
    expect(api.listAccountDeletionRequests).toHaveBeenCalledWith({
      page: 1,
      limit: 25,
    });

    const anna = within(table).getByRole("link", {
      name: "Review the deletion request of anna_lee_3",
    });
    expect(anna.getAttribute("href")).toBe(reviewHref("u3"));
    const emailOnly = within(table).getByRole("link", {
      name: "Review the deletion request of only_email@example.com",
    });
    expect(emailOnly.getAttribute("href")).toBe(reviewHref("u5"));

    expect(within(table).getByText("Due now")).toBeTruthy();
    expect(within(table).getByText("5 days left")).toBeTruthy();
    // At or under the cap the list is whole, so no notice says it was cut
    // (review r3 on #8892, G2).
    expect(screen.queryByText(cutNotice())).toBeNull();
  });

  it("says plainly when no member is waiting", async () => {
    api.listAccountDeletionRequests.mockResolvedValue(answer([]));

    renderPage();

    expect(
      await screen.findByText("No member is waiting for an account deletion"),
    ).toBeTruthy();
    expect(
      screen.getByText(/asked for, in the app or by a Super Admin,/),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("says the list was cut when the server had more than it sorts", async () => {
    api.listAccountDeletionRequests.mockResolvedValue(
      answer([OVERDUE], {
        pagination: { page: 1, limit: 25, total: 500, totalPages: 20 },
        truncated: true,
      }),
    );

    renderPage();

    expect(await screen.findByText(cutNotice(500))).toBeTruthy();
    // Review r1 on #8891, L1: past the cap the server reads in store order.
    expect(screen.getByText(/not always the ones due soonest/)).toBeTruthy();
    // Review r2 on #8891: the server reads 501 and keeps 500, so the notice
    // counts the rows the list shows, not the rows the server read.
    expect(screen.getByText(/This list shows 500 of them/)).toBeTruthy();
    expect(screen.queryByText(/The server read/)).toBeNull();
    expect(screen.getByText("500+ requests")).toBeTruthy();
  });

  it("says the list is whole when the server has exactly as many as it sorts", async () => {
    // At the cap but not past it, the server sorted every request, so the
    // count is exact and no notice says the list was cut (review r4 on #8892).
    api.listAccountDeletionRequests.mockResolvedValue(
      answer([OVERDUE], {
        pagination: { page: 1, limit: 25, total: 500, totalPages: 20 },
        truncated: false,
      }),
    );

    renderPage();

    expect(
      await screen.findByRole("table", { name: "Deletion requests" }),
    ).toBeTruthy();
    expect(screen.getByText("500 requests")).toBeTruthy();
    expect(screen.queryByText("500+ requests")).toBeNull();
    expect(screen.queryByText(cutNotice())).toBeNull();
  });

  it("shows no member list from an older server, and asks it only once", async () => {
    api.listAccountDeletionRequests.mockRejectedValue(
      new DeletionRequestsNotOnServerError(),
    );

    renderPage();

    expect(
      await screen.findByText(/This list needs a newer server/),
    ).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
    expect(api.listAccountDeletionRequests).toHaveBeenCalledTimes(1);
  });

  it("names a refused read and offers no Try again: a 403 is final", async () => {
    api.listAccountDeletionRequests.mockRejectedValue({
      status: 403,
      data: { message: "Forbidden resource" },
    });

    renderPage();

    expect(
      await screen.findByText("Could not load deletion requests"),
    ).toBeTruthy();
    const alerts = screen.getAllByRole("alert");
    expect(alerts).toHaveLength(1);
    expect(
      alerts[0]!.textContent?.startsWith("Could not load deletion requests."),
    ).toBe(true);
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(screen.queryByRole("table")).toBeNull();
    // A 403 is final: the query asks once and never retries it.
    expect(api.listAccountDeletionRequests).toHaveBeenCalledTimes(1);
  });

  it("goes back to page 1 and reads it again when a deletion finished under page 2", async () => {
    const pageOne = Array.from({ length: 25 }, (_, i) => ({
      ...NEXT_WEEK,
      _id: `m${String(i).padStart(2, "0")}`,
      username: `member_${i}`,
    }));
    const drawn = { page: 1, limit: 25, total: 26, totalPages: 2 };
    const shrunk = { page: 1, limit: 25, total: 25, totalPages: 1 };
    api.listAccountDeletionRequests
      .mockResolvedValueOnce(answer(pageOne, { pagination: drawn }))
      // The 26th member's data was removed after the pager was drawn.
      .mockResolvedValueOnce(answer([], { pagination: { ...shrunk, page: 2 } }))
      .mockResolvedValueOnce(answer(pageOne, { pagination: shrunk }));

    renderPage();
    expect(await screen.findByText("26 requests")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));

    // Page 1 again, read fresh: the cached page 1 still says 26.
    await waitFor(() =>
      expect(api.listAccountDeletionRequests).toHaveBeenCalledTimes(3),
    );
    const table = await screen.findByRole("table", {
      name: "Deletion requests",
    });
    expect(
      api.listAccountDeletionRequests.mock.calls.map(([query]) => query),
    ).toEqual([
      { page: 1, limit: 25 },
      { page: 2, limit: 25 },
      { page: 1, limit: 25 },
    ]);
    expect(screen.getByText("25 requests")).toBeTruthy();
    expect(
      within(table).getByRole("link", {
        name: "Review the deletion request of member_0",
      }),
    ).toBeTruthy();
    expect(
      screen.queryByText("No member is waiting for an account deletion"),
    ).toBeNull();
  });

  it("keeps each row's time left while the next page loads", async () => {
    // Review r1 on #8892, L1: page 1's rows stay on screen until page 2
    // answers, and the query's dataUpdatedAt is 0 for page 2 until then, so
    // a countdown from it read about 20,800 days.
    const pageOne = Array.from({ length: 25 }, (_, i) => ({
      ...NEXT_WEEK,
      _id: `m${String(i).padStart(2, "0")}`,
      username: `member_${i}`,
    }));
    api.listAccountDeletionRequests
      .mockResolvedValueOnce(
        answer(pageOne, {
          pagination: { page: 1, limit: 25, total: 26, totalPages: 2 },
        }),
      )
      // Page 2 never answers here, so page 1 stays on screen.
      .mockReturnValueOnce(new Promise(() => {}));

    renderPage();
    expect(await screen.findByText("26 requests")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() =>
      expect(api.listAccountDeletionRequests).toHaveBeenCalledTimes(2),
    );

    const table = screen.getByRole("table", { name: "Deletion requests" });
    expect(
      within(table)
        .queryAllByText(/^\d{3,} days left$/)
        .map((node) => node.textContent),
    ).toEqual([]);
    expect(within(table).getAllByText("5 days left")).toHaveLength(25);
  });
});
