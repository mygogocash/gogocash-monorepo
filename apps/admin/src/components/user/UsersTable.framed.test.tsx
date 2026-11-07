// @vitest-environment happy-dom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { getUsers } = vi.hoisted(() => ({ getUsers: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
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

const USER = {
  _id: "u1",
  address: "0xabc",
  __v: 0,
  email: "test@example.com",
  username: "testuser",
  membershipTier: "GoGoPass Plus",
  subscriptionPlan: "Monthly Premium",
  creditScore: 750,
};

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
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

async function renderTable() {
  const view = render(<UsersTable />);
  await screen.findByText("testuser");
  return view;
}

describe("UsersTable inside the redesigned frame", () => {
  it("uses ggc tokens and none of the navy or indigo classes", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const { container } = await renderTable();
    const table = container.querySelector("table") as HTMLElement;

    expect(table.className).toContain("ggc-");
    expect(table.querySelector("tbody")?.className).toContain("ggc-");
    expect(table.querySelector("thead")?.className).toContain("ggc-");
    const classes = Array.from(container.querySelectorAll("*"))
      .map((el) => el.getAttribute("class") ?? "")
      .join(" ");
    expect(classes.match(/\S*dark:bg-gray-900\S*/g)).toBeNull();
    expect(classes).not.toMatch(/dark:divide-gray-700/);
    expect(classes).not.toMatch(/dark:hover:bg-gray-800/);
    expect(classes).not.toMatch(/dark:border-gray-800/);
    expect(classes).not.toMatch(/\bindigo-|\bbrand-/);
  });

  it("names the scroll region and makes it a tab stop only while the table is wider than its frame", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const { container, unmount } = await renderTable();
    expect(screen.queryByRole("region")).toBeNull();
    unmount();

    const widths = vi
      .spyOn(HTMLElement.prototype, "scrollWidth", "get")
      .mockReturnValue(2000);
    const client = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(800);
    try {
      await renderTable();
      const region = await screen.findByRole("region", {
        name: "GoGoCash Users, scrolls sideways",
      });
      expect(region.getAttribute("tabindex")).toBe("0");
      expect(region.querySelector("table")).toBeTruthy();
      expect(region.className).toContain("overflow-x-auto");
    } finally {
      widths.mockRestore();
      client.mockRestore();
    }
    expect(container).toBeTruthy();
  });

  it("pads cells tighter so the columns fit at 1280", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const { container } = await renderTable();
    const th = container.querySelector("th") as HTMLElement;
    expect(th.className).toContain("px-3");
    expect(th.className).not.toContain("px-6");
    // An address may break, so the Actions column stays in view at 1280.
    expect(
      screen.getByText("test@example.com").closest("td")?.className,
    ).toContain("break-all");
  });

  it("keeps the same columns, data and actions", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    await renderTable();
    for (const name of [
      "User",
      "Email",
      "Role",
      "Market",
      "Tier",
      "Membership",
      "Subscription",
      "Actions",
    ]) {
      expect(screen.getByRole("columnheader", { name })).toBeTruthy();
    }
    expect(screen.getByText("test@example.com")).toBeTruthy();
  });

  it("names the search field", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    await renderTable();
    expect(screen.getByRole("textbox", { name: "Search users" })).toBeTruthy();
  });

  it("titles the list one level under the page H1", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    await renderTable();
    expect(
      screen.getByRole("heading", { level: 2, name: "GoGoCash Users" }),
    ).toBeTruthy();
  });
});

describe("UsersTable with the frame off", () => {
  it("keeps the classic markup exactly", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const { container } = await renderTable();
    const table = container.querySelector("table") as HTMLElement;

    expect(table.className).toBe(
      "min-w-full divide-y divide-gray-200 dark:divide-gray-700",
    );
    expect(table.querySelector("tbody")?.className).toBe(
      "divide-y divide-gray-200 bg-white dark:divide-gray-700 dark:bg-gray-900",
    );
    expect(table.querySelector("th")?.className).toContain("px-6 py-3");
    expect(table.parentElement?.getAttribute("role")).toBeNull();
    expect(screen.queryByRole("textbox", { name: "Search users" })).toBeNull();
    expect(
      screen.getByRole("heading", { level: 3, name: "GoGoCash Users" }),
    ).toBeTruthy();
  });
});
