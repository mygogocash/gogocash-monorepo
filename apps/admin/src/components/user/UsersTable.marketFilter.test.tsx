// @vitest-environment happy-dom
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #1890 — the launch-market scope on the Users list.
 *
 * Same contract as the withdrawals table: the URL owns the filter so the view
 * is linkable, an unlaunched market is stripped from the address bar rather
 * than silently ignored, and the row's own market is shown rather than assumed
 * to be TH.
 */

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getUsers: vi.fn(),
  replace: vi.fn(),
  push: vi.fn(),
  searchParams: new URLSearchParams(),
  countrySet: "all" as "all" | readonly string[],
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getUsers: mocks.getUsers,
    clearError: mocks.clearError,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
  useSearchParams: () => mocks.searchParams,
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: mocks.countrySet,
    canMutateGlobal: true,
    isHq: mocks.countrySet === "all",
  }),
}));

vi.mock("./FormUpdate", () => ({ default: () => null }));
vi.mock("./ViewMyCashback", () => ({ default: () => null }));

import UsersTable from "./UsersTable";

const USER = {
  _id: "u_1",
  address: "0xabc",
  __v: 0,
  email: "somchai@example.com",
  id_crossmint: "",
  id_twitter: "",
  username: "somchai",
  id_firebase: "",
  createdAt: new Date("2026-08-01T00:00:00.000Z"),
  updatedAt: new Date("2026-08-01T00:00:00.000Z"),
  birthdate: null,
  country: null,
  gender: null,
  market: "VN",
};

const page = (data: unknown[] = []) => ({
  data,
  pagination: { page: 1, limit: 12, total: data.length, totalPages: 1 },
});

const marketSelect = () => screen.getByRole("combobox", { name: "Market" });

/**
 * Text of the Market cell in the (single) data row.
 *
 * Located by matching the header index rather than by searching the whole
 * table for the text: "—" also appears in the Tier cell, so a bare
 * `getByText("—")` would pass with no Market column rendered at all.
 */
function marketCellText(): string {
  const headers = screen.getAllByRole("columnheader");
  const index = headers.findIndex((h) => h.textContent?.trim() === "Market");
  expect(index).toBeGreaterThanOrEqual(0);
  const rows = screen.getAllByRole("row");
  const cells = within(rows[rows.length - 1]).getAllByRole("cell");
  return cells[index].textContent?.trim() ?? "";
}

describe("UsersTable market filter", () => {
  beforeEach(() => {
    mocks.clearError.mockReset();
    mocks.replace.mockReset();
    mocks.push.mockReset();
    mocks.getUsers.mockReset().mockResolvedValue(page());
    mocks.searchParams = new URLSearchParams();
    mocks.countrySet = "all";
  });

  afterEach(() => {
    cleanup();
  });

  it('given no ?market= > then "All markets" is selected and no market is sent', async () => {
    render(<UsersTable />);

    await waitFor(() => expect(mocks.getUsers).toHaveBeenCalledTimes(1));
    expect(mocks.getUsers).toHaveBeenCalledWith(
      expect.objectContaining({ market: undefined }),
    );
    expect(marketSelect()).toHaveValue("");
    expect(mocks.replace).not.toHaveBeenCalled();
  });

  it("given ?market=VN > then the select shows VN and the fetch is scoped", async () => {
    mocks.searchParams = new URLSearchParams("market=VN");
    render(<UsersTable />);

    await waitFor(() => expect(mocks.getUsers).toHaveBeenCalledTimes(1));
    expect(mocks.getUsers).toHaveBeenCalledWith(
      expect.objectContaining({ market: "VN", page: 1 }),
    );
    expect(marketSelect()).toHaveValue("VN");
  });

  it("given a market is picked > then only the URL changes (the effect owns the fetch)", async () => {
    const user = userEvent.setup();
    render(<UsersTable />);

    await waitFor(() => expect(mocks.getUsers).toHaveBeenCalledTimes(1));
    mocks.getUsers.mockClear();

    await user.selectOptions(marketSelect(), "PH");

    expect(mocks.replace).toHaveBeenCalledWith("/users?market=PH", {
      scroll: false,
    });
    expect(mocks.getUsers).not.toHaveBeenCalled();
  });

  it("given a search is already in the URL > then picking a market keeps it", async () => {
    const user = userEvent.setup();
    mocks.searchParams = new URLSearchParams("search=somchai&page=4");
    render(<UsersTable />);

    await waitFor(() => expect(mocks.getUsers).toHaveBeenCalledTimes(1));
    await user.selectOptions(marketSelect(), "LA");

    // Paging restarts on purpose: page 4 of TH is not page 4 of LA.
    expect(mocks.replace).toHaveBeenCalledWith(
      "/users?search=somchai&market=LA",
      {
        scroll: false,
      },
    );
  });

  it("given an unlaunched ?market=SG > then it is stripped from the URL", async () => {
    mocks.searchParams = new URLSearchParams("market=SG&search=somchai");
    render(<UsersTable />);

    await waitFor(() => {
      expect(mocks.replace).toHaveBeenCalledWith("/users?search=somchai", {
        scroll: false,
      });
    });
    expect(marketSelect()).toHaveValue("");
  });

  it("renders the row's market in the Market column", async () => {
    mocks.getUsers.mockResolvedValue(page([USER]));
    render(<UsersTable />);

    await screen.findByText("somchai");
    expect(marketCellText()).toBe("VN");
  });

  // A user row written before the field existed carries no market. The API's
  // read filter folds those into the TH view, but the cell must not assert TH
  // for a record that never carried it.
  it("does not fetch when the country assignment is empty", async () => {
    mocks.countrySet = [];
    render(<UsersTable />);

    expect(await screen.findByText(/no users found/i)).toBeInTheDocument();
    expect(mocks.getUsers).not.toHaveBeenCalled();
  });

  it("given a TH country set > then Vietnam is not a market option", async () => {
    mocks.countrySet = ["TH"];
    render(<UsersTable />);

    await waitFor(() => expect(mocks.getUsers).toHaveBeenCalledTimes(1));
    const options = within(marketSelect())
      .getAllByRole("option")
      .map((option) => option.getAttribute("value"));
    expect(options).toEqual(["", "TH"]);
    expect(options).not.toContain("VN");
  });

  it("renders an unmarked user as a dash, not TH", async () => {
    mocks.getUsers.mockResolvedValue(page([{ ...USER, market: undefined }]));
    render(<UsersTable />);

    await screen.findByText("somchai");
    expect(marketCellText()).toBe("—");
  });
});
