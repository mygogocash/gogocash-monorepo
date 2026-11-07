// @vitest-environment happy-dom
/**
 * The day and night switch of the redesigned frame (#5705, S5b): one button at
 * the foot of the rail and the same control in the phone dock's More sheet.
 * It reuses ThemeContext, so a click saves an explicit choice, and a saved
 * Light stays light when the computer is dark (founder decision 5).
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Permission } from "@/lib/rbac";

const nav = { pathname: "/withdraw", search: "" };
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (_p: Permission) => true,
    apiRole: "admin",
    scope: { kind: "hq" },
    countrySet: [],
  }),
}));
vi.mock("@/lib/rbac/geoScope", () => ({
  formatAdminScopeLabel: () => "All markets",
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { name: "Admin", email: "admin@gogocash.co" } },
  }),
  signOut: vi.fn(),
}));
vi.mock("@/components/header/NotificationDropdown", () => ({
  default: () => <button type="button">Notifications</button>,
}));
vi.mock("@/components/auth/RoutePermissionGuard", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/components/PageTransition", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock("@/lib/adminResponsive", () => ({
  publishAdminHeaderBottom: vi.fn(),
  publishAdminSidebarRight: vi.fn(),
}));

import { ThemeProvider } from "@/context/ThemeContext";

import AdminFrame from "./AdminFrame";
import { FRAME_ICON_PATHS } from "./frameIcons";
import FrameThemeSwitch from "./FrameThemeSwitch";

function computerPrefersDark(matches: boolean) {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
}

function renderSwitch(variant: "rail" | "row" = "rail") {
  return render(
    <ThemeProvider>
      <FrameThemeSwitch variant={variant} />
    </ThemeProvider>,
  );
}

const iconPath = (el: HTMLElement) =>
  el.querySelector("svg > path")?.getAttribute("d");

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.classList.remove("dark");
  computerPrefersDark(false);
  if (!("ResizeObserver" in globalThis)) {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
  }
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FrameThemeSwitch", () => {
  it("given light > then a button named Switch to dark mode shows a moon, with a tooltip", async () => {
    renderSwitch();
    const button = await screen.findByRole("button", {
      name: "Switch to dark mode",
    });
    expect(button.getAttribute("title")).toBe("Switch to dark mode");
    expect(iconPath(button)).toBe(FRAME_ICON_PATHS.moon);
    expect(button.getAttribute("type")).toBe("button");
  });

  it("given dark > then the button is named Switch to light mode and shows a sun", async () => {
    window.localStorage.setItem("theme", "dark");
    renderSwitch();
    const button = await screen.findByRole("button", {
      name: "Switch to light mode",
    });
    expect(iconPath(button)).toBe(FRAME_ICON_PATHS.sun);
    expect(button.getAttribute("title")).toBe("Switch to light mode");
  });

  it("given a click > then the theme flips, the choice is saved and the page gets the dark class", async () => {
    renderSwitch();
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch to dark mode" }),
    );
    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch to light mode" }),
    );
    expect(window.localStorage.getItem("theme")).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
  });

  it("given the keyboard > then the button is a focusable native button, so Enter and Space work", async () => {
    renderSwitch();
    const button = await screen.findByRole("button", {
      name: "Switch to dark mode",
    });
    expect(button.tagName).toBe("BUTTON");
    expect(button.getAttribute("tabindex")).toBeNull();
    button.focus();
    expect(document.activeElement).toBe(button);
    expect(button.className).toContain("focus-visible:outline-2");
  });

  it("given the rail variant > then it is a 44px target; the row variant shows the words", async () => {
    const rail = renderSwitch("rail");
    const railButton = await screen.findByRole("button", {
      name: "Switch to dark mode",
    });
    expect(railButton.className).toContain("h-11 w-11");
    expect(railButton.textContent).toBe("");
    rail.unmount();
    renderSwitch("row");
    const row = await screen.findByRole("button", {
      name: "Switch to dark mode",
    });
    expect(row.className).toContain("min-h-11");
    expect(row.textContent).toBe("Switch to dark mode");
  });

  it("given a saved Light and a computer set to dark > then it stays light, until the admin clicks", async () => {
    computerPrefersDark(true);
    window.localStorage.setItem("theme", "light");
    renderSwitch();
    await screen.findByRole("button", { name: "Switch to dark mode" });
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(window.localStorage.getItem("theme")).toBe("light");
  });

  it("given nothing saved and a dark computer > then it follows the computer and saves nothing", async () => {
    computerPrefersDark(true);
    renderSwitch();
    await screen.findByRole("button", { name: "Switch to light mode" });
    expect(window.localStorage.getItem("theme")).toBeNull();
  });
});

describe("AdminFrame > the day and night switch", () => {
  function renderFrame() {
    return render(
      <ThemeProvider>
        <AdminFrame>
          <p>Page body</p>
        </AdminFrame>
      </ThemeProvider>,
    );
  }

  it("given the frame > then the rail has the switch below Settings", async () => {
    renderFrame();
    const switches = await screen.findAllByRole("button", {
      name: "Switch to dark mode",
    });
    const rail = switches
      .map((b) => b.closest("div.border-r"))
      .find((n): n is HTMLElement => n instanceof HTMLElement);
    expect(rail).toBeTruthy();
    const names = within(rail as HTMLElement)
      .getAllByRole("button")
      .map((b) => b.getAttribute("aria-label"));
    const settings = names.indexOf("Settings");
    const toggle = names.indexOf("Switch to dark mode");
    expect(settings).toBeGreaterThan(-1);
    expect(toggle).toBeGreaterThan(settings);
  });

  it("given a phone and the More sheet > then the sheet has the switch, and a click flips the theme", async () => {
    renderFrame();
    const dock = screen.getByTestId("frame-dock");
    fireEvent.click(within(dock).getByRole("button", { name: /More/ }));
    const sheet = await screen.findByRole("dialog", { name: "More" });
    const row = await within(sheet).findByRole("button", {
      name: "Switch to dark mode",
    });
    await act(async () => {
      fireEvent.click(row);
    });
    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(
      within(sheet).getByRole("button", { name: "Switch to light mode" }),
    ).toBeTruthy();
  });

  it("given a section sheet (not More) > then it has no switch", async () => {
    renderFrame();
    const dock = screen.getByTestId("frame-dock");
    fireEvent.click(within(dock).getAllByRole("button")[0]);
    const sheet = await screen.findByRole("dialog");
    expect(
      within(sheet).queryByRole("button", { name: /Switch to/ }),
    ).toBeNull();
  });
});
