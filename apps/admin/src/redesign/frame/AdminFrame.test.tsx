// @vitest-environment happy-dom
/**
 * The redesigned admin frame (Page 1, #3508): which section and page it marks
 * as open, what a rail pick does, the collapse toggle, the phone drawer, and
 * that permissions decide what the menu offers.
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
const push = vi.fn();
const h = vi.hoisted(() => ({ universalSearch: vi.fn() }));
vi.mock("next/navigation", () => ({
  usePathname: () => nav.pathname,
  useSearchParams: () => new URLSearchParams(nav.search),
  useRouter: () => ({ push }),
}));

const permissions: { can: (p: Permission) => boolean } = { can: () => true };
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
vi.mock("@/lib/api/universalSearchApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/universalSearchApi")>()),
  universalSearch: h.universalSearch,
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

import ConfirmDialog from "../ui/ConfirmDialog";
import DetailPanelDock from "../ui/DetailPanelDock";
import AdminFrame from "./AdminFrame";
import { useFramePageCrumbs, useFramePagePlace } from "./pageCrumbs";

function renderFrame() {
  return render(
    <AdminFrame>
      <p>Page body</p>
    </AdminFrame>,
  );
}

/** The desktop nav pane (the drawer holds a second copy when it is open). */
function pane() {
  const rail = screen.getAllByRole("button", { name: "Money" })[0];
  const node = rail.closest("div.flex.h-full");
  if (!node) throw new Error("nav pane not found");
  return within(node as HTMLElement);
}

beforeEach(() => {
  nav.pathname = "/withdraw";
  nav.search = "";
  permissions.can = () => true;
  push.mockReset();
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

// vitest globals are off, so RTL's auto-cleanup never registers.
afterEach(() => {
  cleanup();
});

describe("admin frame > the open page", () => {
  it("given /withdraw > then Money is pressed, Withdraw requests is current and the breadcrumb reads the trail", () => {
    renderFrame();

    expect(
      pane()
        .getByRole("button", { name: "Money" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    const menu = pane().getByRole("navigation", { name: "Money pages" });
    expect(
      within(menu)
        .getByRole("link", { name: "Withdraw requests" })
        .getAttribute("aria-current"),
    ).toBe("page");

    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(crumbs.textContent).toBe("MoneyMoney outWithdraw requests");
    expect(
      within(crumbs)
        .getByText("Withdraw requests")
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.getByText("Page body")).toBeTruthy();
  });

  it("given a member page that names its member > then the name ends the breadcrumb (MemberC board)", () => {
    nav.pathname = "/withdraw/u1";
    function NamedPage() {
      useFramePageCrumbs(["Somchai Jaidee"]);
      return <p>Member</p>;
    }
    render(
      <AdminFrame>
        <NamedPage />
      </AdminFrame>,
    );
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(crumbs.textContent).toBe(
      "MoneyMoney outWithdraw requestsSomchai Jaidee",
    );
    expect(
      within(crumbs).getByText("Somchai Jaidee").getAttribute("aria-current"),
    ).toBe("page");
  });

  it("given a page that names its home in the menu > then the breadcrumb and the menu show that home, not the address it was opened on (owner, 25 Oct 2026)", () => {
    nav.pathname = "/withdraw/u3";
    function MemberPage() {
      useFramePagePlace("/users");
      useFramePageCrumbs(["Charlie Lee", "Profile details"]);
      return <p>Member</p>;
    }
    render(
      <AdminFrame>
        <MemberPage />
      </AdminFrame>,
    );
    expect(
      pane()
        .getByRole("button", { name: "Members" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    const menu = pane().getByRole("navigation", { name: "Members pages" });
    expect(
      within(menu)
        .getByRole("link", { name: "GoGoCash users" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      screen.getByRole("navigation", { name: "Breadcrumb" }).textContent,
    ).toBe("MembersAccountsGoGoCash usersCharlie LeeProfile details");
  });

  it("given the top bar > then it holds the breadcrumb, search and account only, as the page boards draw it (owner, 25 Oct 2026)", () => {
    renderFrame();

    const bar = screen.getByRole("banner");
    expect(
      within(bar).getByRole("navigation", { name: "Breadcrumb" }),
    ).toBeTruthy();
    expect(within(bar).getByRole("searchbox")).toBeTruthy();
    expect(within(bar).queryByText("All markets")).toBeNull();
    expect(
      within(bar).queryByRole("button", { name: "Notifications" }),
    ).toBeNull();
  });

  it("given the frame > then it sets the boards' face, size and equal-width digits for every page in it", () => {
    const { container } = renderFrame();
    const root = (container.firstElementChild?.className ?? "").split(/\s+/);
    expect(root).toEqual(
      expect.arrayContaining([
        "font-ggc",
        "text-ggc-body",
        "text-ggc-ink",
        "tabular-nums",
      ]),
    );
  });

  it("given a page's side panel > then it docks in the main panel under the top bar, edge to edge, outside the page column (Option2.dc.html)", () => {
    render(
      <AdminFrame>
        <div data-testid="page-column">
          <DetailPanelDock>
            <button type="button">Close panel</button>
          </DetailPanelDock>
        </div>
      </AdminFrame>,
    );

    const close = screen.getByRole("button", { name: "Close panel" });
    expect(screen.getByTestId("page-column").contains(close)).toBe(false);
    const layer = screen.getByTestId("detail-panel-layer");
    expect(layer.contains(close)).toBe(true);
    // The layer's area is the main panel's own child, right after the top bar.
    const area = layer.parentElement;
    expect(area?.parentElement?.tagName).toBe("MAIN");
    expect(area?.previousElementSibling).toBe(screen.getByRole("banner"));
  });

  it("given the open menu > then the menu and the page share the width as the boards do (1 to 999 over 304px and 560px)", () => {
    const { container } = renderFrame();
    const classes = (el: Element | null | undefined) =>
      (el?.className ?? "").split(/\s+/);
    const main = container.querySelector("main");
    expect(classes(main)).toContain("flex-[999_1_560px]");
    const pane = main?.previousElementSibling ?? null;
    expect(classes(pane)).toContain("flex-[1_1_304px]");
  });

  it("given a tab in the query > then the tab's own menu item is current", () => {
    nav.pathname = "/brands";
    nav.search = "tab=commission";
    renderFrame();

    const menu = pane().getByRole("navigation", { name: "Partners pages" });
    expect(
      within(menu)
        .getByRole("link", { name: "Commission" })
        .getAttribute("aria-current"),
    ).toBe("page");
    expect(
      within(menu)
        .getByRole("link", { name: "Terms by category" })
        .getAttribute("aria-current"),
    ).toBeNull();
  });

  it.each(["/403", "/profile", "/account-settings"])(
    "given %s, a page outside the menu > then the rail only: no section pressed, no section menu, no breadcrumb (pages 82 and 83, #4354)",
    (path) => {
      nav.pathname = path;
      const { container } = renderFrame();

      expect(pane().queryAllByRole("button", { pressed: true })).toEqual([]);
      expect(screen.queryAllByRole("navigation", { name: / pages$/ })).toEqual(
        [],
      );
      expect(
        screen.queryByRole("navigation", { name: "Breadcrumb" }),
      ).toBeNull();
      const desktopPane =
        container.querySelector("main")?.previousElementSibling;
      const classes = (desktopPane?.className ?? "").split(/\s+/);
      expect(classes).toContain("shrink-0");
      expect(classes).not.toContain("flex-[1_1_304px]");
    },
  );

  it("given a page outside the menu > then the rail offers no collapse button until a section is shown", () => {
    nav.pathname = "/profile";
    renderFrame();
    expect(screen.queryAllByRole("button", { name: "Collapse menu" })).toEqual(
      [],
    );
    fireEvent.click(pane().getByRole("button", { name: "Money" }));
    expect(
      screen.getAllByRole("button", { name: "Collapse menu" }).length,
    ).toBeGreaterThan(0);
  });

  it("given a rail pick on a page outside the menu > then that section's menu shows", () => {
    nav.pathname = "/profile";
    renderFrame();
    fireEvent.click(pane().getByRole("button", { name: "Money" }));
    expect(
      pane().getByRole("navigation", { name: "Money pages" }),
    ).toBeTruthy();
    expect(
      pane()
        .getByRole("button", { name: "Money" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });
});

describe("admin frame > the top search (#4354)", () => {
  it("given a query > then Enter opens Find linked records with it", () => {
    renderFrame();
    const box = within(screen.getByRole("banner")).getByRole("searchbox");
    fireEvent.change(box, { target: { value: "  ORD-123 456  " } });
    fireEvent.submit(box.closest("form") as HTMLFormElement);
    expect(push).toHaveBeenCalledWith("/ops-search?q=ORD-123%20456");
  });

  it("given only spaces > then Enter goes nowhere", () => {
    renderFrame();
    const box = within(screen.getByRole("banner")).getByRole("searchbox");
    fireEvent.change(box, { target: { value: "   " } });
    fireEvent.submit(box.closest("form") as HTMLFormElement);
    expect(push).not.toHaveBeenCalled();
  });

  it("given typing > then nothing is searched in place, and the box and its form have names", () => {
    vi.useFakeTimers();
    try {
      renderFrame();
      const bar = within(screen.getByRole("banner"));
      const box = bar.getByRole("searchbox", { name: "Search linked records" });
      expect(
        bar.getByRole("search", { name: "Find linked records" }),
      ).toBeTruthy();
      fireEvent.change(box, { target: { value: "somchai" } });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(h.universalSearch).not.toHaveBeenCalled();
      expect(bar.queryByRole("listbox")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("given an admin who cannot open Find linked records > then there is no search box", () => {
    permissions.can = (p: Permission) => p !== "conversion:view";
    renderFrame();
    expect(
      within(screen.getByRole("banner")).queryByRole("searchbox"),
    ).toBeNull();
  });

  it("given no search box > then the browser keeps its own Cmd+K", () => {
    permissions.can = (p: Permission) => p !== "conversion:view";
    renderFrame();
    // fireEvent returns false only when a handler called preventDefault.
    expect(fireEvent.keyDown(document, { key: "k", metaKey: true })).toBe(true);
  });

  it("given the search box > then Cmd+K focuses it instead of the browser's own", () => {
    renderFrame();
    expect(fireEvent.keyDown(document, { key: "k", metaKey: true })).toBe(
      false,
    );
    expect(document.activeElement).toBe(
      within(screen.getByRole("banner")).getByRole("searchbox"),
    );
  });

  it("given a kit dialog open over the page > then Cmd+K leaves focus in the dialog, never in the search box behind it (#5309)", () => {
    render(
      <AdminFrame>
        <ConfirmDialog
          open
          title="Switch off Shopee TH?"
          consequence="Members stop seeing Shopee TH until it is switched on again."
          confirmLabel="Switch off Shopee TH"
          onConfirm={() => {}}
          onCancel={() => {}}
        />
      </AdminFrame>,
    );
    const dialog = screen.getByRole("dialog", {
      name: "Switch off Shopee TH?",
    });
    const cancel = within(dialog).getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    // The top bar still keeps Cmd+K from the browser.
    expect(fireEvent.keyDown(document, { key: "k", metaKey: true })).toBe(
      false,
    );
    expect(document.activeElement).toBe(cancel);
    expect(document.activeElement).not.toBe(
      within(screen.getByRole("banner")).getByRole("searchbox"),
    );
  });

  it("given the account button > then it opens the profile menu: Admin guide, Profile, Account settings, Sign out", () => {
    renderFrame();
    const bar = within(screen.getByRole("banner"));
    fireEvent.click(bar.getByRole("button", { name: "Open account menu" }));
    expect(
      bar.getByRole("link", { name: "Admin guide" }).getAttribute("href"),
    ).toBe("/support");
    expect(bar.getByRole("link", { name: "Profile" })).toBeTruthy();
    expect(bar.getByRole("link", { name: "Account settings" })).toBeTruthy();
    expect(bar.getByRole("button", { name: "Sign out" })).toBeTruthy();
  });
});

describe("admin frame > the section menu", () => {
  it("given a section whose pages the drawing leaves untitled > then no group caption shows, only the pages", () => {
    nav.pathname = "/dashboard";
    renderFrame();

    const menu = pane().getByRole("navigation", { name: "Home pages" });
    expect(menu.textContent).toBe(
      "HomePlatform dashboardExecutive overviewPlatform activity",
    );
    // No empty caption box above the first page either: it would add the
    // caption's 6px gap the drawing does not have.
    expect(
      within(menu).getByRole("link", { name: "Platform dashboard" })
        .previousElementSibling,
    ).toBeNull();
  });

  it("given a section with titled groups > then each group's caption sits above its pages", () => {
    renderFrame();

    const menu = pane().getByRole("navigation", { name: "Money pages" });
    expect(menu.textContent).toBe(
      "MoneyMoney outWithdraw requestsReferral payoutsGive rewardsMyCashback contested" +
        "Records and feesCash flowTransactionsFee structure",
    );
  });
});

describe("admin frame > the rail", () => {
  it("given the home tile > then it shows the owner's logo as drawn: green tile in light mode, white tile in dark mode, at the board's 36px (owner, 25 Oct 2026)", () => {
    renderFrame();

    const home = pane().getByRole("link", { name: "GoGoCash admin home" });
    const logos = [...home.querySelectorAll("img")];
    const classes = (el: Element | undefined) =>
      (el?.className ?? "").split(/\s+/);
    const light = logos.find(
      (img) =>
        img.getAttribute("src") === "/images/logo/gogocash-mark-green.svg",
    );
    const dark = logos.find(
      (img) =>
        img.getAttribute("src") === "/images/logo/gogocash-mark-white.svg",
    );

    expect(logos).toHaveLength(2);
    expect(classes(light)).toContain("dark:hidden");
    expect(classes(dark)).toEqual(
      expect.arrayContaining(["hidden", "dark:block"]),
    );
    expect(logos.every((img) => img.getAttribute("alt") === "")).toBe(true);
    expect(home.textContent).toBe("");
    expect(classes(home)).toEqual(expect.arrayContaining(["h-9", "w-9"]));
  });

  it("given the rail > then it shows the drawing's eleven sections in order, Settings under a 32px divider", () => {
    renderFrame();

    const rail = pane()
      .getByRole("link", { name: "GoGoCash admin home" })
      .closest("div");
    const sections = within(rail as HTMLElement)
      .getAllByRole("button")
      .filter((b) => b.hasAttribute("aria-pressed"))
      .map((b) => b.getAttribute("aria-label"));
    expect(sections).toEqual([
      "Home",
      "Inbox",
      "Money",
      "Conversions",
      "Members",
      "Brands",
      "Partners",
      "Marketing",
      "Quest",
      "Store",
      "Settings",
    ]);
    const settings = pane().getByRole("button", { name: "Settings" });
    const divider = settings.previousElementSibling;
    expect((divider?.className ?? "").split(/\s+/)).toEqual(
      expect.arrayContaining(["w-8", "h-px", "my-2"]),
    );
  });

  it("given the pressed rail section > then its colours are swapped: green tile, light-green icon (owner, 25 Oct 2026)", () => {
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Members" }));

    const classes = (name: string) =>
      pane().getByRole("button", { name }).className.split(/\s+/);
    expect(classes("Members")).toEqual(
      expect.arrayContaining(["bg-ggc-accent", "text-ggc-accent-soft"]),
    );
    expect(classes("Members")).not.toContain("bg-ggc-accent-soft");
    expect(classes("Money")).not.toContain("bg-ggc-accent");
  });

  it("given a rail pick > then that section's menu shows and nothing navigates", () => {
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Members" }));

    expect(
      pane()
        .getByRole("button", { name: "Members" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(
      pane()
        .getByRole("button", { name: "Money" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
    const menu = pane().getByRole("navigation", { name: "Members pages" });
    expect(
      within(menu).getByRole("link", { name: "GoGoCash users" }),
    ).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it("given a collapsed menu on a page in the menu > then the rail offers Expand menu", () => {
    renderFrame();
    fireEvent.click(pane().getByRole("button", { name: "Collapse menu" }));
    const expand = screen.getAllByRole("button", { name: "Expand menu" })[0];
    expect(expand.getAttribute("aria-expanded")).toBe("false");
  });

  it("given the menu collapsed and then a page outside the menu > then the rail offers neither button (nothing to expand)", () => {
    const { rerender } = renderFrame();
    fireEvent.click(pane().getByRole("button", { name: "Collapse menu" }));
    nav.pathname = "/profile";
    rerender(
      <AdminFrame>
        <p>Page body</p>
      </AdminFrame>,
    );
    expect(screen.queryAllByRole("button", { name: "Expand menu" })).toEqual(
      [],
    );
    expect(screen.queryAllByRole("button", { name: "Collapse menu" })).toEqual(
      [],
    );
  });

  it("given the collapse button > then the menu hides, and a rail pick brings it back", () => {
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Collapse menu" }));
    expect(
      pane().queryByRole("navigation", { name: "Money pages" }),
    ).toBeNull();
    expect(
      pane()
        .getByRole("button", { name: "Money" })
        .getAttribute("aria-pressed"),
    ).toBe("false");

    fireEvent.click(pane().getByRole("button", { name: "Marketing" }));
    expect(
      pane().getByRole("navigation", { name: "Marketing pages" }),
    ).toBeTruthy();
    expect(
      pane()
        .getByRole("button", { name: "Collapse menu" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
  });
});

describe("admin frame > permissions", () => {
  it("given an admin without withdraw:view > then Withdraw requests is not offered", () => {
    nav.pathname = "/dashboard";
    permissions.can = (p) => p !== "withdraw:view";
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Money" }));
    const menu = pane().getByRole("navigation", { name: "Money pages" });
    expect(
      within(menu).queryByRole("link", { name: "Withdraw requests" }),
    ).toBeNull();
    expect(
      within(menu).getByRole("link", { name: "Transactions" }),
    ).toBeTruthy();
  });
});

describe("admin frame > the phone drawer", () => {
  it("given Open menu > then the drawer opens with focus inside, and Escape closes it and focus returns to Open menu", () => {
    renderFrame();
    const opener = screen.getByRole("button", { name: "Open menu" });
    fireEvent.click(opener);
    const drawer = screen.getByRole("dialog", { name: "Admin menu" });
    expect(
      within(drawer).getByRole("navigation", { name: "Money pages" }),
    ).toBeTruthy();
    expect(drawer.contains(document.activeElement)).toBe(true);

    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog", { name: "Admin menu" })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("given the drawer open > then the page behind dims under the scrim token at 40%, never ink, which turns near-white in dark (#5705)", () => {
    renderFrame();
    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const drawer = screen.getByRole("dialog", { name: "Admin menu" });
    const backdrop = drawer.previousElementSibling as HTMLElement;
    expect(backdrop.getAttribute("aria-label")).toBe("Close menu");
    const classes = backdrop.className.split(/\s+/);
    expect(classes).toEqual(
      expect.arrayContaining(["bg-ggc-scrim/40", "absolute", "inset-0"]),
    );
    expect(classes.some((name) => name.startsWith("bg-ggc-ink"))).toBe(false);
  });

  it("given the drawer's Close menu > then it closes and focus returns to Open menu", () => {
    renderFrame();
    const opener = screen.getByRole("button", { name: "Open menu" });
    fireEvent.click(opener);
    const drawer = screen.getByRole("dialog", { name: "Admin menu" });
    fireEvent.click(within(drawer).getByRole("button", { name: "Close menu" }));
    expect(screen.queryByRole("dialog", { name: "Admin menu" })).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("given a link in the drawer > then following it closes the drawer", () => {
    renderFrame();

    fireEvent.click(screen.getByRole("button", { name: "Open menu" }));
    const drawer = screen.getByRole("dialog", { name: "Admin menu" });
    fireEvent.click(within(drawer).getByRole("link", { name: "Transactions" }));

    expect(screen.queryByRole("dialog", { name: "Admin menu" })).toBeNull();
  });
});
