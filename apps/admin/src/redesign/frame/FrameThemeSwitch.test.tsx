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
      // and scrolls. It sits in a box of its own that carries the edge fades
      // (review round 3 M1); that box is the column's child that shrinks.
      const list = within(rail).getByRole("button", { name: "Home" })
        .parentElement as HTMLElement;
      expect(list.hasAttribute("data-rail-sections")).toBe(true);
      const sectionsBox = list.parentElement as HTMLElement;
      expect(sectionsBox.parentElement).toBe(column);
      // The full rail width (review round 3 L3, mutant T): without `w-full`
      // the column's `items-center` shrinks the box to the 44px buttons, and
      // the scroll box clips every section's focus ring. It stretches the
      // list (no `items-center` of its own), and `-my-1` cancels the list's
      // `py-1`, so every button sits where it does on main (review round 3
      // L2, mutant D). `relative` holds the fades over the list's ends.
      for (const name of [
        "relative",
        "flex",
        "flex-col",
        "min-h-0",
        "w-full",
        "-my-1",
      ])
        expect(sectionsBox.classList.contains(name), name).toBe(true);
      for (const name of ["items-center", "shrink-0", "flex-1"])
        expect(sectionsBox.classList.contains(name), name).toBe(false);
      // The list gives way and scrolls. `py-1` keeps a ring at either end
      // unclipped, and `scroll-py-6` makes keyboard focus stop a fade's
      // height (h-6) short of each end, clear of the fade. Its scrollbar is
      // hidden: a 17px Windows scrollbar left the list 46px wide and cut every
      // ring by 3px (review round 3 L1); the fades say it scrolls instead.
      for (const name of [
        "overflow-y-auto",
        "min-h-0",
        "py-1",
        "scroll-py-6",
        "no-scrollbar",
        "items-center",
      ])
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
        if (child === sectionsBox) continue;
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
    // The labelled row, not the rail's bare icon (review round 3 L3, mutant
    // V): a phone sheet draws the words beside the icon, at 44px tall.
    expect(row.textContent).toBe("Switch to dark mode");
    expect(row.classList.contains("min-h-11")).toBe(true);
    expect(row.classList.contains("w-11")).toBe(false);
    await act(async () => {
      fireEvent.click(row);
    });
    expect(window.localStorage.getItem("theme")).toBe("dark");
    const after = within(sheet).getByRole("button", {
      name: "Switch to light mode",
    });
    expect(after.textContent).toBe("Switch to light mode");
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
    // The labelled row, as in More, not the rail's bare icon (review round 3
    // L3, sibling of mutant V).
    expect(row.textContent).toBe("Switch to dark mode");
    expect(row.classList.contains("w-11")).toBe(false);
    await act(async () => {
      fireEvent.click(row);
    });
    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(pageIsDark()).toBe(true);
  });

  it("given a 390px window and a role with five sections or fewer > then the account menu's bottom sheet carries the 44px switch, its only theme switch on a phone (#5707 review round 1 H1)", async () => {
    permissions.can = (p) => p === "dashboard:view" || p === "inbox:view";
    // A 390px phone with a light computer: below 640px the account menu is
    // the kit Dialog's sheet (#5707), not the popover the test above opens.
    vi.stubGlobal(
      "matchMedia",
      vi.fn((query: string) => {
        const max = /max-width:\s*(\d+)px/.exec(query);
        return {
          matches: max ? 390 <= Number(max[1]) : false,
          media: query,
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
        };
      }),
    );
    renderFrame();
    const dock = screen.getByTestId("frame-dock");
    expect(within(dock).queryByRole("button", { name: "More" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Open account menu" }));
    const sheet = await screen.findByRole("dialog", { name: "Account" });
    const row = await within(sheet).findByRole("button", {
      name: "Switch to dark mode",
    });
    expect(row.textContent).toBe("Switch to dark mode");
    expect(row.classList.contains("min-h-11")).toBe(true);
    expect(row.classList.contains("w-11")).toBe(false);
    // Above Sign out, as in the popover.
    const signOut = within(sheet).getByRole("button", { name: "Sign out" });
    expect(
      row.compareDocumentPosition(signOut) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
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

describe("AdminFrame > the rail's section list on a short window (review round 3 M1)", () => {
  /** Where each list starts, and the rail's own geometry (FrameRail). */
  const LIST_TOP = 100;
  const PAD = 4; // py-1
  const BUTTON = 44; // h-11
  const STEP = 50; // h-11 plus gap-1.5
  const FADE = 24; // h-6

  const isList = (el: Element) => el.hasAttribute("data-rail-sections");
  const contentHeight = (list: Element) =>
    PAD + list.children.length * STEP - (STEP - BUTTON) + PAD;
  const box = (top: number, bottom: number) =>
    ({
      x: 0,
      y: top,
      left: 0,
      right: 64,
      width: 64,
      top,
      bottom,
      height: bottom - top,
      toJSON: () => ({}),
    }) as DOMRect;

  /**
   * A window too short for every section, laid out as Chromium does it:
   * each section list is `height` px tall at y 100, its buttons 44px tall,
   * 6px apart, under 4px of padding, moved up by the list's own scrollTop.
   * happy-dom does no layout, so the rail reads this instead.
   */
  function layOut(height: number) {
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        if (isList(this)) return box(LIST_TOP, LIST_TOP + height);
        const list = this.parentElement;
        if (list && isList(list)) {
          const index = [...list.children].indexOf(this);
          const top = LIST_TOP + PAD + index * STEP - list.scrollTop;
          return box(top, top + BUTTON);
        }
        return box(0, 0);
      },
    );
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(
      function (this: Element) {
        return isList(this) ? contentHeight(this) : 0;
      },
    );
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(
      function (this: HTMLElement) {
        return isList(this) ? Math.min(height, contentHeight(this)) : 0;
      },
    );
  }

  function renderFrameAt(pathname: string) {
    nav.pathname = pathname;
    return render(
      <ThemeProvider>
        <AdminFrame>
          <p>Page body</p>
        </AdminFrame>
      </ThemeProvider>,
    );
  }

  const rails = () => [
    screen.getByTestId("frame-pane-rail"),
    screen.getByTestId("frame-rail"),
  ];
  const listOf = (rail: HTMLElement) =>
    rail.querySelector("[data-rail-sections]") as HTMLElement;
  const fades = (rail: HTMLElement) =>
    [...rail.querySelectorAll<HTMLElement>("[data-edge-fade]")].map(
      (fade) => fade.dataset.edgeFade,
    );
  /** The section the rail marks: pressed on the pane, current on the tablet. */
  const marked = (rail: HTMLElement) =>
    listOf(rail).querySelector<HTMLElement>(
      '[aria-pressed="true"], [aria-current="page"]',
    );

  afterEach(() => {
    vi.restoreAllMocks();
    nav.pathname = "/withdraw";
  });

  it("given 1366x657 on /catalog/orders, where Store sat below the list's end > then on both rails the list scrolls, and only the list, until Store is fully in view", async () => {
    // A 398px list: the rail at 1366x657 (Chromium, review round 3 M1).
    layOut(398);
    renderFrameAt("/catalog/orders");
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    for (const rail of rails()) {
      const list = listOf(rail);
      const store = marked(rail) as HTMLElement;
      expect(store.getAttribute("aria-label")).toBe("Store");
      // To the list's end (502 - 398): Store's foot is in view, and with
      // nothing below it there is no bottom fade to clear.
      expect(list.scrollTop).toBe(104);
      const shown = store.getBoundingClientRect();
      expect(shown.top).toBeGreaterThanOrEqual(LIST_TOP);
      expect(shown.bottom).toBeLessThanOrEqual(LIST_TOP + 398);
      expect(fades(rail)).toEqual(["top"]);
      // The landmark and the page stay where they are.
      expect(rail.scrollTop).toBe(0);
    }
  });

  it("given a shorter list and a shown section in its middle (Marketing on /referral) > then it scrolls just far enough to clear the bottom fade, and both ends show a fade", async () => {
    layOut(300);
    renderFrameAt("/referral");
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    for (const rail of rails()) {
      const list = listOf(rail);
      expect(marked(rail)?.getAttribute("aria-label")).toBe("Marketing");
      // Marketing's foot (100 + 4 + 7 x 50 + 44 = 498) up to 24px above the
      // list's foot (400): 122px, short of the end (202).
      expect(list.scrollTop).toBe(122);
      const shown = (marked(rail) as HTMLElement).getBoundingClientRect();
      expect(shown.bottom).toBe(LIST_TOP + 300 - FADE);
      expect(fades(rail)).toEqual(["top", "bottom"]);
    }
  });

  it("given the shown section already in view > then the list stays put, a fade marks the cut end only, and the fades follow a scroll by hand", async () => {
    layOut(398);
    renderFrameAt("/withdraw");
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    for (const rail of rails()) {
      const list = listOf(rail);
      expect(marked(rail)?.getAttribute("aria-label")).toBe("Money");
      expect(list.scrollTop).toBe(0);
      expect(fades(rail)).toEqual(["bottom"]);

      list.scrollTop = 50;
      fireEvent.scroll(list);
      expect(fades(rail)).toEqual(["top", "bottom"]);

      list.scrollTop = 104;
      fireEvent.scroll(list);
      expect(fades(rail)).toEqual(["top"]);

      list.scrollTop = 0;
      fireEvent.scroll(list);
      expect(fades(rail)).toEqual(["bottom"]);
    }
    // Each fade is the frame's own `page` colour running out to nothing over
    // the list's end, so it works in light and dark; clicks pass through and
    // screen readers skip it.
    const fade = rails()[0].querySelector<HTMLElement>(
      '[data-edge-fade="bottom"]',
    ) as HTMLElement;
    expect(fade.getAttribute("aria-hidden")).toBe("true");
    for (const name of [
      "pointer-events-none",
      "absolute",
      "inset-x-0",
      "bottom-0",
      "h-6",
      "from-ggc-page",
      "to-transparent",
      "bg-linear-to-t",
    ])
      expect(fade.classList.contains(name), name).toBe(true);
  });

  it("given a window tall enough for every section > then nothing scrolls and no fade shows, even for the last section", async () => {
    layOut(600);
    renderFrameAt("/catalog/orders");
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    for (const rail of rails()) {
      expect(listOf(rail).scrollTop).toBe(0);
      expect(fades(rail)).toEqual([]);
    }
  });

  it("given a window made shorter after the first paint > then the resized list brings the shown section back into view and shows its fades", async () => {
    const lists = new Map<Element, ResizeObserverCallback>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(private readonly callback: ResizeObserverCallback) {}
        observe(el: Element) {
          if (isList(el)) lists.set(el, this.callback);
        }
        disconnect() {}
      },
    );
    layOut(600);
    renderFrameAt("/catalog/orders");
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    for (const rail of rails()) {
      expect(listOf(rail).scrollTop).toBe(0);
      expect(fades(rail)).toEqual([]);
    }

    vi.restoreAllMocks();
    layOut(398);
    act(() => {
      for (const callback of lists.values()) callback([], {} as ResizeObserver);
    });
    expect(lists.size).toBe(2);
    for (const rail of rails()) {
      expect(listOf(rail).scrollTop).toBe(104);
      expect(fades(rail)).toEqual(["top"]);
    }
  });

  it("given a rail pick of a section out of view, and then one above the list's top > then each pick scrolls the pane's list to it, and the tablet rail keeps the open page's section", async () => {
    layOut(398);
    renderFrameAt("/withdraw");
    await screen.findAllByRole("button", { name: "Switch to dark mode" });
    const [pane, tablet] = rails();

    fireEvent.click(within(pane).getByRole("button", { name: "Store" }));
    expect(marked(pane)?.getAttribute("aria-label")).toBe("Store");
    expect(listOf(pane).scrollTop).toBe(104);
    expect(fades(pane)).toEqual(["top"]);
    expect(listOf(tablet).scrollTop).toBe(0);

    fireEvent.click(within(pane).getByRole("button", { name: "Home" }));
    expect(marked(pane)?.getAttribute("aria-label")).toBe("Home");
    expect(listOf(pane).scrollTop).toBe(0);
    expect(fades(pane)).toEqual(["bottom"]);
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

  it("given the keyboard alone > then Tab reaches the checked mode and an arrow key moves to the other one and makes the page dark, as a radio group does (review round 3 L4)", async () => {
    const user = userEvent.setup();
    render(
      <ThemeProvider>
        <AppearanceToggle />
      </ThemeProvider>,
    );
    await waitFor(() => expect(checked("Light")).toBe("true"));
    await user.tab();
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Light" }),
    );
    await user.keyboard("{ArrowRight}");
    await waitFor(() => expect(pageIsDark()).toBe(true));
    expect(window.localStorage.getItem("theme")).toBe("dark");
    expect(checked("Dark")).toBe("true");
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Dark" }),
    );
    await user.keyboard("{ArrowLeft}");
    await waitFor(() => expect(pageIsDark()).toBe(false));
    expect(checked("Light")).toBe("true");
    expect(document.activeElement).toBe(
      screen.getByRole("radio", { name: "Light" }),
    );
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
