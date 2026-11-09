// @vitest-environment happy-dom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * #5862 P-L4: the top search opens the Members list with what was typed. An
 * exact member ID stays in the address as `?search=<id>`; a typed email,
 * phone number or name is handed over in this tab's memory and the address
 * carries only `?ref=<reference>`. The list reads it back, and after a reload
 * says the search was not kept.
 */

const mocks = vi.hoisted(() => ({
  clearError: vi.fn(),
  getUsers: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  searchParams: new URLSearchParams(),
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
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
  }),
}));

vi.mock("./FormUpdate", () => ({ default: () => null }));
vi.mock("./ViewMyCashback", () => ({ default: () => null }));

import {
  LINKED_SEARCH_NOT_KEPT,
  LINKED_SEARCH_PARKED_MAX,
  memberListSearchHref,
  readMemberListSearch,
} from "@/lib/linkedSearchHandoff";

import UsersTable from "./UsersTable";

const searchBox = () =>
  screen.getByPlaceholderText(
    "Search by email, user ID, or phone",
  ) as HTMLInputElement;

async function firstFetch() {
  await waitFor(() => expect(mocks.getUsers).toHaveBeenCalledTimes(1));
  await act(async () => {
    await mocks.getUsers.mock.results[0].value;
  });
  return mocks.getUsers.mock.calls[0][0] as { search?: string };
}

beforeEach(() => {
  mocks.getUsers.mockReset().mockResolvedValue({
    data: [],
    pagination: { page: 1, limit: 12, total: 0, totalPages: 1 },
  });
  mocks.searchParams = new URLSearchParams();
});

afterEach(() => {
  cleanup();
});

describe("UsersTable search handed over by the top search (#5862 P-L4)", () => {
  it.each([
    ["an email", "somchai@example.com"],
    ["a phone number", "0812345678"],
  ])(
    "given ?ref= for %s > then searches it, and the address never held it",
    async (_label, typed) => {
      const href = memberListSearchHref("/users", typed);
      mocks.searchParams = new URL(href, "http://admin.test").searchParams;
      expect(mocks.searchParams.has("search")).toBe(false);
      expect(href).not.toContain(typed);

      render(<UsersTable />);

      expect((await firstFetch()).search).toBe(typed);
      expect(searchBox().value).toBe(typed);
      expect(screen.queryByText(LINKED_SEARCH_NOT_KEPT)).toBeNull();
    },
  );

  it("given an exact member ID in ?search= > then searches it as before", async () => {
    mocks.searchParams = new URLSearchParams("search=652a3ed1d92d82000b8b5035");

    render(<UsersTable />);

    expect((await firstFetch()).search).toBe("652a3ed1d92d82000b8b5035");
    expect(screen.queryByText(LINKED_SEARCH_NOT_KEPT)).toBeNull();
  });

  // #5862 review L2: the tab keeps only the last LINKED_SEARCH_PARKED_MAX
  // typed searches, so typing in the top search box can drop the one this
  // list opened with while the list is still on screen.
  it("given a ?ref= list on screen > when the top search drops its search from memory, then the list keeps it and never says it was not kept", async () => {
    const href = memberListSearchHref("/users", "mali.k@example.com");
    mocks.searchParams = new URL(href, "http://admin.test").searchParams;

    render(<UsersTable />);
    expect((await firstFetch()).search).toBe("mali.k@example.com");

    for (let n = 0; n < LINKED_SEARCH_PARKED_MAX; n += 1) {
      memberListSearchHref("/users", `typed${n}@example.com`);
    }
    expect(readMemberListSearch(mocks.searchParams).lost).toBe(true);

    // The admin clears the box: the list is unfiltered by choice, not
    // because a search was lost.
    fireEvent.change(searchBox(), { target: { value: "" } });
    expect(searchBox().value).toBe("");
    expect(screen.queryByText(LINKED_SEARCH_NOT_KEPT)).toBeNull();
  });

  it("given a ?ref= this tab no longer holds (a reload, a new tab) > then lists everyone and says the search was not kept", async () => {
    mocks.searchParams = new URLSearchParams("ref=0123456789abcdef");

    render(<UsersTable />);

    expect((await firstFetch()).search).toBe("");
    expect(searchBox().value).toBe("");
    expect(screen.getByText(LINKED_SEARCH_NOT_KEPT)).toBeInTheDocument();
  });
});
