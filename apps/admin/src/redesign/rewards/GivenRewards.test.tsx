// @vitest-environment happy-dom
/**
 * Given rewards filters (#4178): Type, Given by, Date, and search.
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
  getRewardHistory: vi.fn(),
  getRewardGivers: vi.fn(),
}));

vi.mock("@/lib/api/adminModulesApi", () => ({
  getRewardHistory: api.getRewardHistory,
  getRewardGivers: api.getRewardGivers,
}));

import GivenRewards from "./GivenRewards";

import { makeTestQueryClient } from "@/redesign/testing/appQueryClient";

const ADMIN_A = "aa".repeat(12);
const ADMIN_B = "bb".repeat(12);
const MEMBER = "507f1f77bcf86cd799439011";

const ROW = {
  given_at: "2026-10-27T10:15:00.000Z",
  user_id: MEMBER,
  username: "mina.k",
  reward_kind: "compensation" as const,
  amount: 75,
  currency: "THB",
  reason: "Shopee make-good",
  reference: "TICKET-42",
  given_by: "arun.w",
  source: "reward_conversion" as const,
  source_id: "conv_1",
};

function renderList() {
  const client = makeTestQueryClient();
  return render(
    <QueryClientProvider client={client}>
      <GivenRewards />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  api.getRewardGivers.mockResolvedValue([
    { id: ADMIN_A, name: "arun.w" },
    { id: ADMIN_B, name: "ploy.k" },
  ]);
  api.getRewardHistory.mockResolvedValue({
    data: [ROW],
    meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("GivenRewards filters (#4178)", () => {
  it("lists server history with the four filters", async () => {
    renderList();
    expect(
      await screen.findByRole("heading", { name: "Given rewards" }),
    ).toBeTruthy();
    expect(await screen.findByText("mina.k")).toBeTruthy();
    expect(screen.getAllByText("Compensation").length).toBeGreaterThan(0);
    expect(screen.getByText("TICKET-42")).toBeTruthy();
    expect(screen.getAllByText("arun.w").length).toBeGreaterThan(0);
    expect(screen.getByText("Shopee make-good")).toBeTruthy();

    const search = screen.getByRole("search", {
      name: "Search given rewards",
    });
    expect(within(search).getByLabelText("Type")).toBeTruthy();
    expect(within(search).getByLabelText("Given by")).toBeTruthy();
    expect(within(search).getByLabelText("Date")).toBeTruthy();
    expect(
      within(search).getByPlaceholderText(
        "Member, member ID, reason or reference",
      ),
    ).toBeTruthy();
  });

  it("sends given_by and q with the other filters", async () => {
    renderList();
    await screen.findByText("mina.k");
    const user = userEvent.setup();

    await user.selectOptions(screen.getByLabelText("Type"), "prize");
    await user.selectOptions(screen.getByLabelText("Given by"), ADMIN_A);
    await user.selectOptions(screen.getByLabelText("Date"), "7d");
    await user.type(
      screen.getByPlaceholderText("Member, member ID, reason or reference"),
      "TICKET-42",
    );

    await waitFor(() => {
      const last = api.getRewardHistory.mock.calls.at(-1)?.[0];
      expect(last).toMatchObject({
        kind: "prize",
        given_by: ADMIN_A,
        q: "TICKET-42",
      });
      expect(last.from).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(last.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });
  });

  it("shows the server's words when the list is refused", async () => {
    api.getRewardHistory.mockRejectedValue(
      Object.assign(new Error('Forbidden: this action requires "viewer"'), {
        response: {
          data: { message: 'Forbidden: this action requires "viewer"' },
        },
      }),
    );
    renderList();
    expect(
      await screen.findByText(/Could not load given rewards/i),
    ).toBeTruthy();
    expect(
      screen.getByText('Forbidden: this action requires "viewer"'),
    ).toBeTruthy();
  });

  it("shows Nothing yet when the unfiltered list is empty", async () => {
    api.getRewardHistory.mockResolvedValue({
      data: [],
      meta: { total: 0, page: 1, limit: 20, totalPages: 0 },
    });
    renderList();
    expect(await screen.findByText("Nothing yet")).toBeTruthy();
  });
});

describe("GivenRewards: a member is shown by username (D3, #3667)", () => {
  it("the Member cell is the username over the ID, with Copy user ID of the username", async () => {
    renderList();
    const table = await screen.findByRole("table", { name: "Given rewards" });
    expect(within(table).getByText("mina.k")).toBeTruthy();
    expect(within(table).getAllByText(MEMBER)).toHaveLength(1);
    expect(
      within(table).getByRole("button", { name: "Copy user ID of mina.k" }),
    ).toBeTruthy();
  });

  it("a member with no username: the user ID once, with Copy user ID", async () => {
    api.getRewardHistory.mockResolvedValue({
      data: [{ ...ROW, username: "  " }],
      meta: { total: 1, page: 1, limit: 20, totalPages: 1 },
    });
    renderList();
    const table = await screen.findByRole("table", { name: "Given rewards" });
    expect(within(table).getAllByText(MEMBER)).toHaveLength(1);
    expect(
      within(table).getByRole("button", { name: "Copy user ID" }),
    ).toBeTruthy();
    expect(
      within(table).queryByRole("button", { name: /^Copy (member|user) ID ./ }),
    ).toBeNull();
  });
});
