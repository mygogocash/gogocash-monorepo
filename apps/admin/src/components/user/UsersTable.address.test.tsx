// @vitest-environment happy-dom
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opening a member from the Members list must not put the member's name or
 * email into the page address. The address stays in the browser history, goes
 * out as the referrer and is recorded with page views, so the admin's rule
 * (redesign/ui/useAddressView.ts) keeps only IDs and fixed words there. The
 * detail page's header takes the name from the member record instead.
 */

const { getUsers, push } = vi.hoisted(() => ({
  getUsers: vi.fn(),
  push: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => ({ get: () => null }),
}));

vi.mock("@/hooks/useApi", () => ({
  useApi: () => ({
    loading: false,
    error: null,
    getUsers,
    clearError: vi.fn(),
  }),
}));

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: () => true,
    countrySet: "all",
    canMutateGlobal: true,
    isHq: true,
  }),
}));

vi.mock("@/components/user/FormUpdate", () => ({ default: () => null }));
vi.mock("@/components/user/ViewMyCashback", () => ({ default: () => null }));

import UsersTable from "./UsersTable";

const MEMBER_ID = "64b0c0ffee0000000000a129";
// A fixed instant, so the row renders the same on every run and in every
// time zone. No assertion here reads a date.
const JOINED_AT = new Date("2026-01-15T03:00:00.000Z");

const USER = {
  _id: MEMBER_ID,
  address: "0xabc",
  __v: 0,
  email: "member.one@example.com",
  id_crossmint: "",
  id_twitter: "",
  username: "member_one",
  id_firebase: "",
  createdAt: JOINED_AT,
  updatedAt: JOINED_AT,
  birthdate: null,
  country: null,
  gender: null,
};

/** The one address `router.push` was given, after checking it was one. */
function pushedAddress(): string {
  expect(push).toHaveBeenCalledTimes(1);
  const [href] = push.mock.calls[0] as [string];
  return href;
}

function expectNoPersonalData(href: string) {
  const url = new URL(href, "http://admin.test");
  expect(url.searchParams.has("name")).toBe(false);
  for (const value of [USER.username, USER.email]) {
    expect(decodeURIComponent(href)).not.toContain(value);
  }
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1280,
  });
  getUsers.mockResolvedValue({
    data: [USER],
    pagination: { page: 1, limit: 12, total: 1, totalPages: 1 },
  });
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("UsersTable member address", () => {
  it("given a member row > when it is opened > then the address holds the member ID and from=users, never the name or email", async () => {
    render(<UsersTable />);
    const row = (await screen.findByText(USER.username)).closest("tr");
    expect(row).not.toBeNull();

    await userEvent.click(row as HTMLElement);

    const href = pushedAddress();
    expect(href).toBe(`/withdraw/${MEMBER_ID}?from=users`);
    expectNoPersonalData(href);
  });

  it("given a member row > when Edit is chosen from its menu > then the address adds editUser=1 and still holds no name or email", async () => {
    render(<UsersTable />);
    const row = (await screen.findByText(USER.username)).closest("tr");
    expect(row).not.toBeNull();

    await userEvent.click(
      within(row as HTMLElement).getByRole("button", { name: /actions/i }),
    );
    await userEvent.click(screen.getByRole("menuitem", { name: "Edit" }));

    const href = pushedAddress();
    expect(href).toBe(`/withdraw/${MEMBER_ID}?from=users&editUser=1`);
    expectNoPersonalData(href);
  });
});
