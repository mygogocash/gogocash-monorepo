// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Opening a member from the MyCashback list must not put the member's name or
 * email into the page address (see UsersTable.address.test.tsx for why). The
 * detail page's header takes the name from the MyCashback record instead.
 */

const mocks = vi.hoisted(() => ({
  listMyCashbackUsers: vi.fn(),
  push: vi.fn(),
}));

vi.mock("@/lib/api/myCashbackUsersApi", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/lib/api/myCashbackUsersApi")>();
  return {
    ...actual,
    listMyCashbackUsers: mocks.listMyCashbackUsers,
  };
});

vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    countrySet: "all",
    can: () => true,
    isHq: true,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push }),
  useSearchParams: () => new URLSearchParams(),
}));

import MyCashbackUsersTable from "./MyCashbackUsersTable";

const MYCASHBACK_ID = "64b0c0ffee0000000000b129";

const ROW = {
  _id: MYCASHBACK_ID,
  firstName: "Test",
  lastName: "Member",
  email: "test.member@example.com",
};

function renderTable() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MyCashbackUsersTable />
    </QueryClientProvider>,
  );
}

/** The one address `router.push` was given, after checking it was one. */
function pushedAddress(): string {
  expect(mocks.push).toHaveBeenCalledTimes(1);
  const [href] = mocks.push.mock.calls[0] as [string];
  return href;
}

function expectNoPersonalData(href: string) {
  const url = new URL(href, "http://admin.test");
  expect(url.searchParams.has("name")).toBe(false);
  for (const value of [ROW.firstName, ROW.lastName, ROW.email]) {
    expect(decodeURIComponent(href)).not.toContain(value);
  }
}

beforeEach(() => {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: 1280,
  });
  mocks.listMyCashbackUsers.mockReset().mockResolvedValue({
    data: [ROW],
    pagination: { page: 1, limit: 12, total: 1, totalPages: 1 },
  });
});

afterEach(() => {
  cleanup();
  mocks.push.mockReset();
});

describe("MyCashbackUsersTable member address", () => {
  it("given a MyCashback row > when it is opened > then the address holds the ID and from=mycashback, never the name or email", async () => {
    renderTable();
    const row = (await screen.findByText("Test Member")).closest("tr");
    expect(row).not.toBeNull();

    await userEvent.click(row as HTMLElement);

    const href = pushedAddress();
    expect(href).toBe(`/withdraw/${MYCASHBACK_ID}?from=mycashback`);
    expectNoPersonalData(href);
  });

  it("given a MyCashback row > when View info is pressed > then the same address, with no name or email", async () => {
    renderTable();
    const row = (await screen.findByText("Test Member")).closest("tr");
    expect(row).not.toBeNull();

    await userEvent.click(
      within(row as HTMLElement).getByRole("button", { name: "View info" }),
    );

    const href = pushedAddress();
    expect(href).toBe(`/withdraw/${MYCASHBACK_ID}?from=mycashback`);
    expectNoPersonalData(href);
  });
});
