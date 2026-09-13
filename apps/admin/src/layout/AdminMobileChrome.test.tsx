// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(resolve(root, rel), "utf8");

vi.mock("@/components/common/ThemeToggleButton", () => ({
  ThemeToggleButton: () => (
    <button type="button" aria-label="Switch to dark mode">
      Toggle theme
    </button>
  ),
}));

vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: {
      user: { name: "fronk.kunanon", email: "fronk@example.com" },
    },
    status: "authenticated",
  }),
  signOut: vi.fn(),
}));

vi.mock("@/lib/adminDirectApi", () => ({
  isAdminDirectApiEnabled: () => false,
}));

vi.mock("@/lib/api", () => ({
  apiClient: {
    logoutDirectAdminSession: vi.fn(),
    logoutBffAdminSession: vi.fn(),
  },
}));

vi.mock("@/lib/adminSignOut", () => ({
  performAdminSignOut: vi.fn(),
}));

import UserDropdown from "@/components/header/UserDropdown";

afterEach(() => {
  cleanup();
});

describe("admin mobile chrome contracts", () => {
  it("AppHeader > given phone chrome > then More owns nav and avatar owns account", () => {
    const header = read("layout/AppHeader.tsx");
    expect(header).not.toContain("isApplicationMenuOpen");
    expect(header).not.toContain("Open application menu");
    expect(header).toContain("UserDropdown compact showThemeInMenu");
    expect(header).toContain(
      "hidden h-11 min-h-[44px] w-11 min-w-[44px] items-center justify-center rounded-lg border border-gray-200 text-gray-500 lg:flex",
    );
    expect(header).toContain('aria-label="Toggle navigation sidebar"');
    expect(header).toContain("lg:hidden");
  });

  it("AppSidebarContent > given overlay open > then anchors to the right edge", () => {
    const sidebar = read("layout/AppSidebarContent.tsx");
    expect(sidebar).toContain("right-0");
    expect(sidebar).toContain("translate-x-full");
    expect(sidebar).toContain(
      'data-admin-overlay-edge={isMobileOpen ? "right"',
    );
    expect(sidebar).not.toContain("-translate-x-full");
  });
});

describe("UserDropdown", () => {
  it("given compact > then the trigger is avatar-only and the menu anchors right with theme", async () => {
    const user = userEvent.setup();
    render(<UserDropdown compact showThemeInMenu />);

    const trigger = screen.getByRole("button", { name: "Open account menu" });
    expect(trigger).toBeInTheDocument();
    expect(screen.queryByText("fronk.kunanon")).not.toBeInTheDocument();

    await user.click(trigger);
    expect(screen.getByText("fronk.kunanon")).toBeInTheDocument();
    expect(screen.getByText("Theme")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /switch to dark mode/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: /edit profile/i }),
    ).toBeInTheDocument();

    const menu = trigger.parentElement?.querySelector(".absolute.right-0");
    expect(menu).toBeTruthy();
  });

  it("given desktop chip > then the name stays on the trigger and theme is not in the menu", async () => {
    const user = userEvent.setup();
    render(<UserDropdown />);

    expect(screen.getByText("fronk.kunanon")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Open account menu" }));
    expect(screen.queryByText("Theme")).not.toBeInTheDocument();
  });
});
