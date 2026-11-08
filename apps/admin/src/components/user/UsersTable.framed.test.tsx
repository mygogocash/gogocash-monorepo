// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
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

/**
 * A member as production sends one (#5809 r1 M1): a 24-hex Mongo `_id`, a
 * wallet of `0x` and 40 hex characters, a long name and a long address.
 */
const REAL_ID = "65f1c2a9e4b0c8d7f3a1b2c3";
const REAL_WALLET = "0x7a3f9b2c4d5e6f708192a3b4c5d6e7f8091a2c91";
const REAL_USER = {
  _id: REAL_ID,
  address: REAL_WALLET,
  __v: 0,
  email: "kanokwan.srisawat2026@gmail.com",
  username: "kanokwan_srisawat_bkk_2026",
  membershipTier: "Basic",
  subscriptionPlan: "Annual Premium",
  creditScore: 900,
};

function answerWith(users: Record<string, unknown>[], totalPages = 1): void {
  getUsers.mockResolvedValue({
    data: users,
    pagination: { page: 1, limit: 12, total: users.length, totalPages },
  });
}

function setWidth(width: number): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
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
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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
        name: "GoGoCash users, scrolls sideways",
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

  it("pads cells 12px so the columns fit at 1280", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const { container } = await renderTable();
    const cells = Array.from(container.querySelectorAll("tbody td"));

    expect(cells[0].className).toBe("px-3 py-3 whitespace-nowrap");
    expect(cells[1].className).toBe("px-3 py-3");
    expect(cells[2].className).toBe("px-3 py-3 whitespace-nowrap");
    expect(cells[3].className).toBe(
      "text-ggc-body text-ggc-ink px-3 py-3 whitespace-nowrap",
    );
    expect(cells.at(-1)?.className).toBe(
      "relative px-3 py-3 whitespace-nowrap",
    );
  });

  it("heads the columns in sentence case, as the kit does", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const { container } = await renderTable();
    for (const th of Array.from(container.querySelectorAll("th"))) {
      expect(th.className).toBe(
        "text-ggc-caption text-ggc-ink-muted px-3 py-3 text-left font-medium",
      );
    }
  });

  it("keeps a real address whole and lets it break only in front of the @", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    answerWith([REAL_USER]);
    const { container } = render(<UsersTable />);
    await screen.findByText("kanokwan_srisawat_bkk_2026");

    const email = container.querySelector("tbody td:nth-child(2) > div");
    expect(email?.innerHTML).toBe("kanokwan.srisawat2026<wbr>@gmail.com");
    expect(email?.textContent).toBe("kanokwan.srisawat2026@gmail.com");
    expect(email?.className).toBe(
      "text-ggc-body text-ggc-ink max-w-[14rem] break-words",
    );
    const classes = Array.from(container.querySelectorAll("*"))
      .map((el) => el.getAttribute("class") ?? "")
      .join(" ");
    expect(classes).not.toMatch(/break-all|overflow-wrap:anywhere/);
  });

  it("draws an address with no @ as it is", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    answerWith([{ ...REAL_USER, email: "no-at-sign" }]);
    const { container } = render(<UsersTable />);
    await screen.findByText("kanokwan_srisawat_bkk_2026");

    const email = container.querySelector("tbody td:nth-child(2) > div");
    expect(email?.innerHTML).toBe("no-at-sign");
  });

  it("cuts a 24-hex ID, a 42-character wallet and a long name, keeping each whole value", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    answerWith([REAL_USER]);
    render(<UsersTable />);
    const name = await screen.findByText("kanokwan_srisawat_bkk_2026");

    expect(name.className).toBe(
      "text-ggc-body text-ggc-ink max-w-[10rem] truncate font-medium",
    );
    expect(name.getAttribute("title")).toBe("kanokwan_srisawat_bkk_2026");
    const id = screen.getByText(`ID: ${REAL_ID}`);
    expect(id.className).toBe("min-w-0 max-w-[6.5rem] truncate");
    expect(id.getAttribute("title")).toBe(REAL_ID);
    const wallet = screen.getByText(`Wallet: ${REAL_WALLET}`);
    expect(wallet.className).toBe("min-w-0 max-w-[6.5rem] truncate");
    expect(wallet.getAttribute("title")).toBe(REAL_WALLET);

    fireEvent.click(screen.getByTitle("Copy user ID"));
    fireEvent.click(screen.getByTitle("Copy wallet address"));
    expect(writeText.mock.calls).toEqual([[REAL_ID], [REAL_WALLET]]);
  });

  it("dresses the rest of the list in ggc classes", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    const { container } = await renderTable();
    const table = container.querySelector("table") as HTMLElement;
    const row = table.querySelector("tbody tr") as HTMLElement;

    expect((container.firstElementChild as HTMLElement).className).toBe(
      "rounded-ggc-xl border border-ggc-line bg-ggc-surface font-ggc",
    );
    expect(table.parentElement?.className).toBe(
      "min-w-0 max-w-full overflow-x-auto overscroll-x-contain",
    );
    expect(table.parentElement?.parentElement?.className).toBe(
      "border-ggc-line border-t p-4",
    );
    expect(row.className).toBe("hover:bg-ggc-subtle cursor-pointer");
    expect(screen.getByText("ID: u1").parentElement?.className).toBe(
      "text-ggc-caption text-ggc-ink-muted flex items-center",
    );
    expect(within(row).getByText("User").className).toBe(
      "rounded-ggc-pill bg-ggc-accent-soft text-ggc-accent-strong text-ggc-caption inline-flex px-2 py-1 font-medium",
    );
    expect(within(row).getByText("T").parentElement?.className).toBe(
      "bg-ggc-accent-soft flex h-10 w-10 items-center justify-center rounded-full",
    );
    expect(within(row).getByRole("button", { name: /Actions/ }).className).toBe(
      "rounded-ggc-md border-ggc-line-strong bg-ggc-surface text-ggc-ink text-ggc-control-sm hover:bg-ggc-subtle inline-flex h-9 items-center justify-center border px-3 gap-1 disabled:cursor-not-allowed disabled:opacity-50",
    );
  });

  it("draws the pager in ggc tokens with 36px steps", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    answerWith([USER], 3);
    const { container } = await renderTable();

    for (const label of ["Previous", "Next"]) {
      expect(screen.getByRole("button", { name: label }).className).toBe(
        "rounded-ggc-md border-ggc-line-strong bg-ggc-surface text-ggc-ink text-ggc-control-sm hover:bg-ggc-subtle focus-visible:outline-ggc-focus inline-flex h-9 items-center justify-center border px-3 focus-visible:outline-2 disabled:cursor-not-allowed disabled:opacity-50",
      );
    }
    const classes = Array.from(container.querySelectorAll("*"))
      .map((el) => el.getAttribute("class") ?? "")
      .join(" ");
    expect(classes).not.toMatch(/dark:bg-gray-900|lg:h-7/);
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
      screen.getByRole("heading", { level: 2, name: "GoGoCash users" }),
    ).toBeTruthy();
  });
});

describe("UsersTable cards inside the frame, below 1024px", () => {
  it("draws the ggc pill, avatar and Actions button in the classic card", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    setWidth(390);
    const { container } = await renderTable();
    const card = container.querySelector("article") as HTMLElement;

    expect(container.querySelector("table")).toBeNull();
    expect(within(card).getByText("User").className).toBe(
      "rounded-ggc-pill bg-ggc-accent-soft text-ggc-accent-strong text-ggc-caption inline-flex px-2 py-1 font-medium",
    );
    expect(within(card).getByText("T").parentElement?.className).toBe(
      "bg-ggc-accent-soft flex h-10 w-10 items-center justify-center rounded-full",
    );
    expect(
      within(card).getByRole("button", { name: /Actions/ }).className,
    ).toMatch(/^rounded-ggc-md border-ggc-line-strong bg-ggc-surface /);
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
      screen.getByRole("heading", { level: 3, name: "GoGoCash users" }),
    ).toBeTruthy();
  });

  it("keeps every classic class string as main draws it", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    answerWith([USER, { ...REAL_USER, membershipTier: "Basic" }], 3);
    const { container } = render(<UsersTable />);
    await screen.findByText("testuser");
    const table = container.querySelector("table") as HTMLElement;
    const row = table.querySelector("tbody tr") as HTMLElement;
    const cells = Array.from(row.querySelectorAll("td"));

    expect((container.firstElementChild as HTMLElement).className).toBe(
      "rounded-2xl border border-gray-200 bg-white dark:border-gray-800 dark:bg-white/[0.03]",
    );
    expect(screen.getByRole("heading", { level: 3 }).className).toBe(
      "text-base font-medium text-gray-800 dark:text-white/90",
    );
    expect(screen.getByText("Total: 2 users").className).toBe(
      "mt-1 text-sm text-gray-500 dark:text-gray-400",
    );
    expect(screen.getByText("Sort by").className).toBe(
      "flex items-center gap-1.5 text-xs text-gray-500 dark:text-gray-400",
    );
    expect(table.parentElement?.parentElement?.className).toBe(
      "border-t border-gray-100 p-4 sm:p-6 dark:border-gray-800 dark:bg-white/[0.02]",
    );
    expect(table.parentElement?.className).toBe(
      "min-w-0 max-w-full overflow-x-auto overscroll-x-contain [-webkit-overflow-scrolling:touch]",
    );
    expect(table.querySelector("thead")?.className).toBe(
      "bg-gray-50 dark:bg-white/[0.02]",
    );
    for (const th of Array.from(table.querySelectorAll("th"))) {
      expect(th.className).toBe(
        "px-6 py-3 text-left text-xs font-medium tracking-wider text-gray-500 uppercase dark:text-gray-400",
      );
    }
    expect(row.className).toBe(
      "cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-800",
    );
    expect(cells[0].className).toBe("px-6 py-4 whitespace-nowrap");
    expect(cells[1].className).toBe("px-6 py-4 whitespace-nowrap");
    expect(cells[2].className).toBe("px-6 py-4 whitespace-nowrap");
    expect(cells[3].className).toBe(
      "px-6 py-4 text-sm whitespace-nowrap text-gray-900 dark:text-gray-100",
    );
    expect(cells.at(-1)?.className).toBe(
      "relative px-6 py-4 text-sm font-medium whitespace-nowrap",
    );
    const email = cells[1].firstElementChild as HTMLElement;
    expect(email.className).toBe("text-sm text-gray-900 dark:text-gray-100");
    expect(email.innerHTML).toBe("test@example.com");
    const name = within(row).getByText("testuser");
    expect(name.className).toBe(
      "text-sm font-medium text-gray-900 dark:text-gray-100",
    );
    expect(name.hasAttribute("title")).toBe(false);
    const id = within(row).getByText("ID: u1");
    expect(id.hasAttribute("class")).toBe(false);
    expect(id.hasAttribute("title")).toBe(false);
    expect(id.parentElement?.className).toBe(
      "flex items-center text-xs text-gray-500 dark:text-gray-400",
    );
    const wallet = within(row).getByText("Wallet: 0xabc");
    expect(wallet.hasAttribute("class")).toBe(false);
    expect(wallet.hasAttribute("title")).toBe(false);
    expect(within(row).getByText("T").parentElement?.className).toBe(
      "flex h-10 w-10 items-center justify-center rounded-full bg-gray-300 dark:bg-white/[0.03]",
    );
    expect(within(row).getByText("T").className).toBe(
      "text-sm font-medium text-gray-700 dark:text-gray-200",
    );
    expect(within(row).getByText("User").className).toBe(
      "inline-flex rounded-full bg-green-100 px-2 py-1 text-xs font-semibold text-green-800 dark:bg-green-900 dark:text-green-200",
    );
    expect(within(row).getByText("GoGoPass Plus").className).toBe(
      "inline-flex rounded-full px-2 py-1 text-xs font-semibold bg-pink-100 text-pink-800 dark:bg-pink-900 dark:text-pink-200",
    );
    expect(screen.getByText("Basic").className).toBe(
      "inline-flex rounded-full px-2 py-1 text-xs font-semibold bg-gray-100 text-gray-700 dark:bg-white/[0.02] dark:text-gray-300",
    );
    expect(within(row).getByRole("button", { name: /Actions/ }).className).toBe(
      "inline-flex h-9 items-center justify-center rounded-lg border border-gray-300 bg-white px-3 text-xs text-gray-700 hover:bg-gray-50 lg:h-7 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.03] gap-1 disabled:cursor-not-allowed disabled:opacity-50",
    );
    expect(screen.getByRole("button", { name: "Next" }).className).toBe(
      "inline-flex h-9 items-center justify-center rounded-lg border border-gray-300 bg-white px-3 text-xs text-gray-700 hover:bg-gray-50 lg:h-7 dark:border-gray-600 dark:bg-gray-900 dark:text-gray-300 dark:hover:bg-white/[0.03] disabled:cursor-not-allowed disabled:opacity-50",
    );
  });

  it("keeps the classic pill and avatar in the cards below 1024px", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    setWidth(390);
    const { container } = await renderTable();
    const card = container.querySelector("article") as HTMLElement;

    expect(within(card).getByText("User").className).toBe(
      "inline-flex rounded-full bg-green-100 px-2 py-1 text-xs font-semibold text-green-800 dark:bg-green-900 dark:text-green-200",
    );
    expect(within(card).getByText("T").parentElement?.className).toBe(
      "flex h-10 w-10 items-center justify-center rounded-full bg-gray-300 dark:bg-white/[0.03]",
    );
  });
});
