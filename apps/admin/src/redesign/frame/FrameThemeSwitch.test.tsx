// @vitest-environment happy-dom
/**
 * The day and night switch of the redesigned frame (#5705, S5b): one button
 * right under Settings on the rail, the same control in the phone dock's More
 * sheet, and in the account menu on a phone whose dock has no More. It reuses
 * ThemeContext, so a click saves an explicit choice, and a saved Light stays
 * light when the computer is dark (founder decision 5).
 */
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Permission } from "@/lib/rbac";

const nav = { pathname: "/withdraw", search: "" };
const permissions = vi.hoisted(() => ({
  can: (_p: string) => true as boolean,
}));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({
    can: (p: Permission) => permissions.can(p),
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

import AppearanceToggle from "../account/AppearanceToggle";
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

/**
 * The icon paths the stylesheet shows in a mode. Both icons are drawn, and the
 * `dark` class on <html> picks one, so the first paint before hydration is
 * right too (review L2): light hides `hidden`; dark shows `dark:block` and
 * hides `dark:hidden`.
 */
function shownIcons(el: Element, mode: "light" | "dark") {
  return [...el.querySelectorAll("svg")]
    .filter((svg) => {
      const c = svg.classList;
      if (mode === "light") return !c.contains("hidden");
      if (c.contains("dark:block")) return true;
      return !c.contains("hidden") && !c.contains("dark:hidden");
    })
    .map((svg) => svg.querySelector("path")?.getAttribute("d"));
}

const pageIsDark = () => document.documentElement.classList.contains("dark");

beforeEach(() => {
  window.localStorage.clear();
  document.documentElement.classList.remove("dark");
  computerPrefersDark(false);
  permissions.can = () => true;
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
    expect(pageIsDark()).toBe(false);
    expect(shownIcons(button, "light")).toEqual([FRAME_ICON_PATHS.moon]);
    expect(button.getAttribute("type")).toBe("button");
  });

  it("given dark > then the button is named Switch to light mode and shows a sun", async () => {
    window.localStorage.setItem("theme", "dark");
    renderSwitch();
    const button = await screen.findByRole("button", {
      name: "Switch to light mode",
    });
    await waitFor(() => expect(pageIsDark()).toBe(true));
    expect(shownIcons(button, "dark")).toEqual([FRAME_ICON_PATHS.sun]);
    expect(button.getAttribute("title")).toBe("Switch to light mode");
  });

  it("given the first paint, before the theme is read > then the page's dark class alone picks the sun, so dark never flashes a moon (review L2)", () => {
    // The server and the first client render know only "light"; the inline
    // script has already put `dark` on <html> for an admin in dark.
    const host = document.createElement("div");
    host.innerHTML = renderToString(
      <ThemeProvider>
        <FrameThemeSwitch variant="rail" />
      </ThemeProvider>,
    );
    const button = host.querySelector("button") as HTMLElement;
    expect(shownIcons(button, "dark")).toEqual([FRAME_ICON_PATHS.sun]);
    expect(shownIcons(button, "light")).toEqual([FRAME_ICON_PATHS.moon]);
  });

  it("given a click > then the theme flips, the choice is saved and the page gets the dark class", async () => {
    renderSwitch();
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch to dark mode" }),
    );
    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(pageIsDark()).toBe(true);
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch to light mode" }),
    );
    expect(window.localStorage.getItem("theme")).toBe("light");
    expect(pageIsDark()).toBe(false);
  });

  it.each(["rail", "row"] as const)(
    "given the keyboard and the %s variant > then the button is a focusable native button with a visible focus ring (review L3)",
    async (variant) => {
      renderSwitch(variant);
      const button = await screen.findByRole("button", {
        name: "Switch to dark mode",
      });
      expect(button.tagName).toBe("BUTTON");
      expect(button.getAttribute("tabindex")).toBeNull();
      button.focus();
      expect(document.activeElement).toBe(button);
      expect(button.classList.contains("focus-visible:outline-2")).toBe(true);
      expect(
        button.classList.contains("focus-visible:outline-ggc-accent"),
      ).toBe(true);
      expect(button.classList.contains("focus-visible:outline-offset-2")).toBe(
        true,
      );
    },
  );

  it("given the rail variant > then it is a 44px target that never shrinks; the row variant shows the words", async () => {
    const rail = renderSwitch("rail");
    const railButton = await screen.findByRole("button", {
      name: "Switch to dark mode",
    });
    expect(railButton.className).toContain("h-11 w-11");
    expect(railButton.classList.contains("shrink-0")).toBe(true);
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
    expect(pageIsDark()).toBe(false);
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

  /** The two rails: the desktop pane's and the tablet one (768 to 1023px). */
  const rails = () => [
    screen.getByTestId("frame-pane-rail"),
    screen.getByTestId("frame-rail"),
  ];

  it("given the frame > then on both rails the switch sits directly under Settings, above the spacer (review L3)", async () => {
    renderFrame();
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    for (const rail of rails()) {
      const settings = within(rail).getByRole("button", { name: "Settings" });
      const toggle = within(rail).getByRole("button", {
        name: "Switch to dark mode",
      });
      expect(settings.nextElementSibling).toBe(toggle);
      // The spacer that pushes Collapse to the foot comes after the switch.
      expect(toggle.nextElementSibling?.classList.contains("flex-1")).toBe(
        true,
      );
    }
  });

  it("given a short window > then no rail control shrinks below 44px (review M3)", async () => {
    renderFrame();
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    for (const rail of rails()) {
      for (const button of within(rail).getAllByRole("button")) {
        expect(
          button.classList.contains("shrink-0"),
          button.getAttribute("aria-label") ?? "",
        ).toBe(true);
      }
      const divider = rail.querySelector('[aria-hidden="true"].h-px');
      expect(divider?.classList.contains("shrink-0")).toBe(true);
    }
  });

  it("given a short window > then only the section list scrolls, and Settings, the switch and Collapse stay pinned at the rail's foot (review round 2 M1)", async () => {
    renderFrame();
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    const [desktop, tablet] = rails();
    for (const rail of [desktop, tablet]) {
      const column = rail.firstElementChild as HTMLElement;
      // The column is the landmark's height, never taller, so the landmark
      // itself does not scroll its foot out of view.
      expect(column.classList.contains("h-full")).toBe(true);
      expect(column.classList.contains("min-h-full")).toBe(false);
      expect(column.classList.contains("self-start")).toBe(false);

      // The sections sit in their own list, which is the part that gives way
      // and scrolls; its padding keeps the focus rings unclipped.
      const list = within(rail).getByRole("button", { name: "Home" })
        .parentElement as HTMLElement;
      expect(list.parentElement).toBe(column);
      for (const name of ["overflow-y-auto", "min-h-0", "py-1", "scroll-py-1"])
        expect(list.classList.contains(name), name).toBe(true);
      expect(list.classList.contains("shrink-0")).toBe(false);
      expect(list.classList.contains("flex-1")).toBe(false);
      const sections = within(list).getAllByRole("button");
      expect(sections.map((b) => b.getAttribute("aria-label"))).not.toContain(
        "Settings",
      );
      expect(sections.length).toBeGreaterThan(5);

      // Every other part of the column holds its size: the foot controls
      // are its own children, outside the list, and only the spacer grows.
      const foot = [
        within(rail).getByRole("button", { name: "Settings" }),
        within(rail).getByRole("button", { name: "Switch to dark mode" }),
      ];
      const collapse = within(rail).queryByRole("button", {
        name: "Collapse menu",
      });
      if (rail === desktop) expect(collapse).not.toBeNull();
      if (collapse) foot.push(collapse);
      for (const control of foot) {
        expect(
          control.parentElement,
          control.getAttribute("aria-label") ?? "",
        ).toBe(column);
      }
      for (const child of column.children) {
        if (child === list) continue;
        const grows = child.classList.contains("flex-1");
        expect(
          grows
            ? child.classList.contains("min-h-0")
            : child.classList.contains("shrink-0"),
          child.outerHTML.slice(0, 80),
        ).toBe(true);
      }
      expect(
        [...column.children].filter((c) => c.classList.contains("flex-1")),
      ).toHaveLength(1);

      // A window too short even for the foot still scrolls, as a last resort.
      expect(rail.classList.contains("overflow-y-auto")).toBe(true);
      expect(rail.classList.contains("min-h-0")).toBe(true);
    }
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

  it("given More opened from the keyboard > then focus lands on the first page, not on the switch, so Enter opens a page and saves no theme (review M1)", async () => {
    const user = userEvent.setup();
    renderFrame();
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    const more = within(screen.getByTestId("frame-dock")).getByRole("button", {
      name: "More",
    });
    more.focus();
    await user.keyboard("{Enter}");
    const sheet = await screen.findByRole("dialog", { name: "More" });
    const pages = within(sheet).getByRole("navigation", { name: "More pages" });
    const first = within(pages).getAllByRole("link")[0];
    expect(document.activeElement).toBe(first);
    expect(document.activeElement?.textContent).toBe("Customer inbox");
    expect(window.localStorage.getItem("theme")).toBeNull();
    expect(pageIsDark()).toBe(false);
    // The switch is still one Shift+Tab away.
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(
      within(sheet).getByRole("button", { name: "Switch to dark mode" }),
    );
  });

  it("given a section sheet (not More) > then it has no switch, and focus still lands on its first page", async () => {
    renderFrame();
    const dock = screen.getByTestId("frame-dock");
    fireEvent.click(within(dock).getAllByRole("button")[0]);
    const sheet = await screen.findByRole("dialog");
    expect(
      within(sheet).queryByRole("button", { name: /Switch to/ }),
    ).toBeNull();
    expect(document.activeElement).toBe(within(sheet).getAllByRole("link")[0]);
  });

  it("given a phone and a role with five sections or fewer, so the dock has no More > then the account menu carries the switch, on phones only (review L1)", async () => {
    permissions.can = (p) => p === "dashboard:view" || p === "inbox:view";
    renderFrame();
    const dock = screen.getByTestId("frame-dock");
    expect(within(dock).queryByRole("button", { name: "More" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    const menu = document.getElementById(
      screen
        .getByRole("button", { name: "Open account menu" })
        .getAttribute("aria-controls") ?? "",
    ) as HTMLElement;
    const row = await within(menu).findByRole("button", {
      name: "Switch to dark mode",
    });
    // From 768px the rail has the switch, so the menu's copy is phones only.
    expect(row.closest(".md\\:hidden")).not.toBeNull();
    await act(async () => {
      fireEvent.click(row);
    });
    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(pageIsDark()).toBe(true);
  });

  it("given a role whose dock has More > then the account menu has no switch, since More carries it", async () => {
    renderFrame();
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    const menu = document.getElementById(
      screen
        .getByRole("button", { name: "Open account menu" })
        .getAttribute("aria-controls") ?? "",
    ) as HTMLElement;
    expect(within(menu).getByText("Sign out")).toBeTruthy();
    expect(
      within(menu).queryByRole("button", { name: /Switch to/ }),
    ).toBeNull();
  });
});

describe("Account settings' Appearance beside the rail switch (review M2)", () => {
  function renderBoth() {
    return render(
      <ThemeProvider>
        <FrameThemeSwitch variant="rail" />
        <AppearanceToggle />
      </ThemeProvider>,
    );
  }
  const checked = (name: "Light" | "Dark") =>
    screen.getByRole("radio", { name }).getAttribute("aria-checked");

  it("given Dark picked on Appearance and then the rail switched to light > then Appearance shows Light, and pressing Dark makes the page dark again", async () => {
    renderBoth();
    await screen.findByRole("button", { name: "Switch to dark mode" });

    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(pageIsDark()).toBe(true));
    expect(checked("Dark")).toBe("true");

    fireEvent.click(
      screen.getByRole("button", { name: "Switch to light mode" }),
    );
    await waitFor(() => expect(pageIsDark()).toBe(false));
    expect(window.localStorage.getItem("theme")).toBe("light");
    expect(checked("Light")).toBe("true");
    expect(checked("Dark")).toBe("false");

    fireEvent.click(screen.getByRole("radio", { name: "Dark" }));
    await waitFor(() => expect(pageIsDark()).toBe(true));
    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(checked("Dark")).toBe("true");
    expect(
      screen.getByRole("button", { name: "Switch to light mode" }),
    ).toBeTruthy();
  });

  it("given nothing saved and a dark computer > then Appearance shows Dark, as the page and the rail switch do (review round 2 L1)", async () => {
    computerPrefersDark(true);
    renderBoth();
    await screen.findByRole("button", { name: "Switch to light mode" });
    expect(pageIsDark()).toBe(true);
    expect(checked("Dark")).toBe("true");
    expect(checked("Light")).toBe("false");
    expect(window.localStorage.getItem("theme")).toBeNull();
  });

  it("given the rail switched first > then Appearance follows it at once", async () => {
    renderBoth();
    fireEvent.click(
      await screen.findByRole("button", { name: "Switch to dark mode" }),
    );
    await waitFor(() => expect(pageIsDark()).toBe(true));
    expect(checked("Dark")).toBe("true");
    expect(checked("Light")).toBe("false");
  });
});
