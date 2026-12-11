// @vitest-environment happy-dom
/**
 * The redesigned admin frame (Page 1, #3508): which section and page it marks
 * as open, what a rail pick does, the collapse toggle, the phone dock and the
 * tablet rail with their section sheets (#5707), and that permissions decide
 * what the menu offers.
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
import { MotionConfigContext } from "motion/react";
import { useContext, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readLinkedSearch } from "@/lib/linkedSearchHandoff";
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
// The palette's typed lookup (#5796, slice 2b) is CommandPalette.lookup.test.tsx's
// to prove; here it finds nothing, so no test makes a real request.
vi.mock("@/lib/api/adminV2SharedApi", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/adminV2SharedApi")>()),
  lookupMembersAndRecords: vi.fn(async () => ({
    members: [],
    membersMore: false,
    records: [],
    recordsMore: false,
    orderNumbersUnavailable: false,
  })),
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

// The frame's day and night switch reads the theme; these tests do not mount a provider.
vi.mock("@/context/ThemeContext", () => ({
  useTheme: () => ({
    theme: "light",
    hasExplicitPreference: false,
    toggleTheme: () => {},
  }),
}));

import { useIsFrameDrawn } from "@/components/theme/frameDrawn";

import { MotionReadyProbe, stubMedia, waitForMotion } from "../testing/motion";
import ConfirmDialog from "../ui/ConfirmDialog";
import UnsavedBar from "../ui/UnsavedBar";
import CreateBar from "../create-brand/CreateBar";
import DetailPanelDock from "../ui/DetailPanelDock";
import StateBlock from "../ui/StateBlock";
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
  // The pane holds the rail's landmark and the section menu beside it. Found
  // by the landmark, not by class: the rail's own column is `h-full` too.
  const node = screen.getByTestId("frame-pane-rail").parentElement;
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

  /** The breadcrumb's links: each one's words and the page it opens. */
  function crumbLinks() {
    return within(screen.getByRole("navigation", { name: "Breadcrumb" }))
      .queryAllByRole("link")
      .map((link) => [link.textContent, link.getAttribute("href")]);
  }

  it("given /withdraw?view=pending > then each crumb before Pending opens its page (founder, 10 Dec 2026)", () => {
    nav.search = "view=pending";
    renderFrame();
    expect(crumbLinks()).toEqual([
      ["Money", "/withdraw"],
      ["Money out", "/withdraw"],
      ["Withdraw requests", "/withdraw"],
    ]);
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(
      within(crumbs).getByText("Pending").getAttribute("aria-current"),
    ).toBe("page");
  });

  it("given a member page placed under GoGoCash users > then its crumbs open the members list, and the member is the page you are on", () => {
    nav.pathname = "/withdraw/u3";
    function MemberPage() {
      useFramePagePlace("/users");
      useFramePageCrumbs(["Charlie Lee"]);
      return <p>Member</p>;
    }
    render(
      <AdminFrame>
        <MemberPage />
      </AdminFrame>,
    );
    expect(crumbLinks()).toEqual([
      ["Members", "/users"],
      ["Accounts", "/users"],
      ["GoGoCash users", "/users"],
    ]);
    const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
    expect(
      within(crumbs).getByText("Charlie Lee").getAttribute("aria-current"),
    ).toBe("page");
  });

  /** The breadcrumb's current page, or null when the trail ends above it. */
  function currentCrumb() {
    return screen
      .getByRole("navigation", { name: "Breadcrumb" })
      .querySelector("[aria-current]");
  }

  it("given a page found under a menu item (/quest/q1/edit under Quest list) > then that item stays a link back, and no crumb is the page you are on (review r2 on #8894, L1)", () => {
    nav.pathname = "/quest/q1/edit";
    renderFrame();
    expect(crumbLinks()).toEqual([
      ["Quest", "/quest"],
      ["Quest list", "/quest"],
    ]);
    expect(currentCrumb()).toBeNull();
  });

  it("given a member page placed under GoGoCash users before it names its member > then GoGoCash users stays a link back (review r2 on #8894, L1)", () => {
    nav.pathname = "/withdraw/u3";
    function LoadingMemberPage() {
      useFramePagePlace("/users");
      return <p>Loading…</p>;
    }
    render(
      <AdminFrame>
        <LoadingMemberPage />
      </AdminFrame>,
    );
    expect(crumbLinks()).toEqual([
      ["Members", "/users"],
      ["Accounts", "/users"],
      ["GoGoCash users", "/users"],
    ]);
    expect(currentCrumb()).toBeNull();
  });

  it("given a member section page > then the member's name opens their hub, and the section is the page you are on (review r2 on #8894, L2)", () => {
    nav.pathname = "/withdraw/u3";
    function MemberSectionPage() {
      useFramePagePlace("/users");
      useFramePageCrumbs([
        { label: "Charlie Lee", href: "/withdraw/u3" },
        "Profile details",
      ]);
      return <p>Member</p>;
    }
    render(
      <AdminFrame>
        <MemberSectionPage />
      </AdminFrame>,
    );
    expect(crumbLinks()).toEqual([
      ["Members", "/users"],
      ["Accounts", "/users"],
      ["GoGoCash users", "/users"],
      ["Charlie Lee", "/withdraw/u3"],
    ]);
    expect(currentCrumb()?.textContent).toBe("Profile details");
  });

  it("given the member's hub > then the name that opens the hub is the page you are on, as words (review r2 on #8894, L2)", () => {
    nav.pathname = "/withdraw/u3";
    function MemberHubPage() {
      useFramePagePlace("/users");
      useFramePageCrumbs([{ label: "Charlie Lee", href: "/withdraw/u3" }]);
      return <p>Member</p>;
    }
    render(
      <AdminFrame>
        <MemberHubPage />
      </AdminFrame>,
    );
    expect(crumbLinks().map(([label]) => label)).not.toContain("Charlie Lee");
    expect(currentCrumb()?.textContent).toBe("Charlie Lee");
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
    // The desktop pane leads the row, after Skip to content, which takes no
    // width (#5705 S6); the tablet rail sits between (#5707).
    const [skip, pane] = Array.from(
      container.firstElementChild?.children ?? [],
    );
    expect(skip?.textContent).toBe("Skip to content");
    expect(classes(skip)).toContain("sr-only");
    expect(classes(pane)).toEqual(
      expect.arrayContaining(["lg:flex", "flex-[1_1_304px]"]),
    );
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

  it.each([
    ["/profile", "AccountProfile", "Profile"],
    ["/account-settings", "AccountAccount settings", "Account settings"],
  ])(
    "given %s > then the breadcrumb names the account page (#5705 P2-13)",
    (path, trail, last) => {
      nav.pathname = path;
      renderFrame();
      const crumbs = screen.getByRole("navigation", { name: "Breadcrumb" });
      expect(crumbs.textContent).toBe(trail);
      expect(crumbs.querySelector('[aria-current="page"]')?.textContent).toBe(
        last,
      );
    },
  );

  it.each(["/403", "/profile", "/account-settings"])(
    "given %s, a page outside the menu > then the rail only: no section pressed, no section menu (pages 82 and 83, #4354)",
    (path) => {
      nav.pathname = path;
      const { container } = renderFrame();

      expect(pane().queryAllByRole("button", { pressed: true })).toEqual([]);
      expect(screen.queryAllByRole("navigation", { name: / pages$/ })).toEqual(
        [],
      );
      if (path === "/403") {
        expect(
          screen.queryByRole("navigation", { name: "Breadcrumb" }),
        ).toBeNull();
      }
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

// The classic skin (`classic-skin` piece): classic page bodies take the
// GoGoCash palette from a scope on the page column, so the frame's own chrome
// stays as it is and production, which does not list the piece, is unchanged.
describe("admin frame > the classic skin (classic-skin piece)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given the production mix, which does not list classic-skin > then nothing in the frame carries the skin", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    renderFrame();

    expect(screen.getByText("Page body")).toBeTruthy();
    expect(document.querySelector("[data-classic-skin]")).toBeNull();
  });

  it("given classic-skin beside the frame > then the page column carries the skin and the top bar does not", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,classic-skin");
    renderFrame();

    const scopes = document.querySelectorAll("[data-classic-skin]");
    expect(scopes).toHaveLength(1);
    expect(scopes[0].contains(screen.getByText("Page body"))).toBe(true);
    expect(scopes[0].contains(screen.getByRole("banner"))).toBe(false);
  });
});

describe("admin frame > the top search and the command palette (#4354, #5796)", () => {
  /** The top bar's search box, the palette's door. */
  function topBox() {
    return within(screen.getByRole("banner")).getByRole("searchbox", {
      name: "Find by ID, email, phone or order number",
    });
  }

  function palette() {
    return screen.getByRole("dialog", { name: /^Find a page/ });
  }

  function paletteBox() {
    return within(palette()).getByRole("combobox") as HTMLInputElement;
  }

  function offered() {
    return within(palette())
      .getAllByRole("option")
      .map(
        (option) => option.querySelector("[data-part='label']")?.textContent,
      );
  }

  it("given Cmd+K or Ctrl+K > then the palette opens instead of the browser's own, focus in its combobox", () => {
    renderFrame();
    // fireEvent returns false only when a handler called preventDefault.
    expect(fireEvent.keyDown(document, { key: "k", metaKey: true })).toBe(
      false,
    );
    expect(document.activeElement).toBe(paletteBox());
    fireEvent.keyDown(paletteBox(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(fireEvent.keyDown(document, { key: "k", ctrlKey: true })).toBe(
      false,
    );
    expect(document.activeElement).toBe(paletteBox());
  });

  it("given Cmd+K with the palette open > then it stays open, one palette, and the browser still never gets the key", () => {
    renderFrame();
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(fireEvent.keyDown(paletteBox(), { key: "k", metaKey: true })).toBe(
      false,
    );
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(document.activeElement).toBe(paletteBox());
  });

  it("given K alone, or Cmd+Shift+K > then no palette and the key is left alone", () => {
    renderFrame();
    expect(fireEvent.keyDown(document, { key: "k" })).toBe(true);
    expect(
      fireEvent.keyDown(document, { key: "K", metaKey: true, shiftKey: true }),
    ).toBe(true);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("given a click on the top search > then the palette opens; Escape closes it and focus goes back to the box", async () => {
    const user = userEvent.setup();
    renderFrame();
    await user.click(topBox());
    expect(document.activeElement).toBe(paletteBox());
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(topBox());
  });

  it("given typing in the top search > then the palette opens with what was typed, and the box itself stays empty", async () => {
    const user = userEvent.setup();
    renderFrame();
    act(() => topBox().focus());
    await user.keyboard("with");
    expect(paletteBox().value).toBe("with");
    expect(topBox()).toHaveValue("");
    const pages = offered();
    expect(pages[0]).toBe("Withdraw requests");
    expect(pages[pages.length - 1]).toBe("Find linked records for “with”");
  });

  it("given Enter or the down arrow on the empty top search > then the palette opens", async () => {
    const user = userEvent.setup();
    renderFrame();
    act(() => topBox().focus());
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(paletteBox());
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(topBox());
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(paletteBox());
  });

  it.each([
    ["an order number", "ORD-123 456"],
    ["an email", "somchai@example.com"],
    ["a phone number", "+66 81 234 5678"],
  ])(
    "given %s typed in the top search > then Enter opens Find linked records with it, never in the address (#5796 L4)",
    (_label, typed) => {
      renderFrame();
      fireEvent.change(topBox(), { target: { value: `  ${typed}  ` } });
      fireEvent.keyDown(paletteBox(), { key: "Enter" });
      expect(push).toHaveBeenCalledTimes(1);
      const pushed = String(push.mock.calls[0][0]);
      expect(pushed).toMatch(/^\/ops-search\?ref=[0-9a-f]{16}$/);
      expect(
        readLinkedSearch(new URL(pushed, "http://admin.test").searchParams),
      ).toEqual({ q: typed, lost: false });
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("given an exact ID typed in the top search > then Enter keeps it in the address, as before the palette", () => {
    renderFrame();
    fireEvent.change(topBox(), {
      target: { value: " 66f1c2a9e4b07d3a1c5e8f20 " },
    });
    fireEvent.keyDown(paletteBox(), { key: "Enter" });
    expect(push).toHaveBeenCalledWith("/ops-search?q=66f1c2a9e4b07d3a1c5e8f20");
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("given the phone bar's search icon > then it opens the palette, which fills the window below 640px; Escape closes it with focus back on the icon (#5707 focus rule, #5796)", async () => {
    const user = userEvent.setup();
    renderFrame();
    const icon = within(screen.getByRole("banner")).getByRole("button", {
      name: "Open search",
    });
    await user.click(icon);
    expect(document.activeElement).toBe(paletteBox());
    // No search row opens in the bar: the box stays hidden below 640px.
    expect(topBox().closest("form")?.parentElement?.classList).toContain(
      "max-sm:hidden",
    );
    // The palette placement: the whole window below 640px.
    expect(palette().classList).toContain("h-full");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(icon);
  });

  it("given an order number typed in the palette opened from the phone search icon > then Enter opens Find linked records with it, as the phone search row did, kept out of the address (#5796 L4)", async () => {
    const user = userEvent.setup();
    renderFrame();
    await user.click(
      within(screen.getByRole("banner")).getByRole("button", {
        name: "Open search",
      }),
    );
    fireEvent.change(paletteBox(), { target: { value: " ORD-1 " } });
    fireEvent.keyDown(paletteBox(), { key: "Enter" });
    expect(push).toHaveBeenCalledTimes(1);
    const pushed = String(push.mock.calls[0][0]);
    expect(pushed).toMatch(/^\/ops-search\?ref=[0-9a-f]{16}$/);
    expect(
      readLinkedSearch(new URL(pushed, "http://admin.test").searchParams),
    ).toEqual({ q: "ORD-1", lost: false });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it.each([
    ["a phone window", () => ({ matches: true })],
    ["no matchMedia", undefined],
  ])(
    "given Cmd+K on %s > then the palette opens, never the old phone search row (#5796)",
    (_name, matchMedia) => {
      vi.stubGlobal("matchMedia", matchMedia);
      try {
        renderFrame();
        expect(fireEvent.keyDown(document, { key: "k", metaKey: true })).toBe(
          false,
        );
        expect(document.activeElement).toBe(paletteBox());
        expect(topBox().closest("form")?.parentElement?.classList).toContain(
          "max-sm:hidden",
        );
      } finally {
        vi.unstubAllGlobals();
      }
    },
  );

  it("given only spaces > then Find linked records is not offered, so Enter never runs an empty search: it opens the first page, as with nothing typed", () => {
    renderFrame();
    fireEvent.change(topBox(), { target: { value: "   " } });
    expect(
      within(palette()).queryByRole("option", {
        name: /^Find linked records for/,
      }),
    ).toBeNull();
    fireEvent.keyDown(paletteBox(), { key: "Enter" });
    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/dashboard");
  });

  it("given a page picked in the palette > then it opens, the palette closes and focus lands on the page, never the body", () => {
    const { container } = renderFrame();
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    fireEvent.change(paletteBox(), { target: { value: "fee structure" } });
    fireEvent.keyDown(paletteBox(), { key: "Enter" });
    expect(push).toHaveBeenCalledWith("/fee");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(container.querySelector("main"));
  });

  it("given the page changes under the palette (Back) > then it closes", () => {
    const { rerender } = renderFrame();
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(palette()).toBeTruthy();
    nav.pathname = "/transactions";
    rerender(
      <AdminFrame>
        <p>Page body</p>
      </AdminFrame>,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("given typing > then nothing is searched in place, and the box and its form have names", () => {
    vi.useFakeTimers();
    try {
      renderFrame();
      const bar = within(screen.getByRole("banner"));
      expect(
        bar.getByRole("search", { name: "Find linked records" }),
      ).toBeTruthy();
      fireEvent.change(topBox(), { target: { value: "somchai" } });
      act(() => {
        vi.advanceTimersByTime(1000);
      });
      expect(h.universalSearch).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("given a role with few pages > then the palette lists exactly the pages the menu draws for it, section by section", () => {
    permissions.can = (p: Permission) =>
      p === "withdraw:view" || p === "dashboard:view";
    renderFrame();
    // Every page the drawn menu offers, read section by section from the rail.
    const rail = pane().getByRole("navigation", { name: "Sections" });
    const sectionNames = within(rail)
      .getAllByRole("button", { pressed: false })
      .concat(within(rail).queryAllByRole("button", { pressed: true }))
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((name) => !/menu$/i.test(name));
    const menuPages = sectionNames.flatMap((name) => {
      fireEvent.click(pane().getByRole("button", { name }));
      return within(pane().getByRole("navigation", { name: `${name} pages` }))
        .getAllByRole("link")
        .map((link) => link.textContent);
    });
    expect(menuPages).toEqual(
      expect.arrayContaining(["Withdraw requests", "Platform dashboard"]),
    );

    fireEvent.keyDown(document, { key: "k", metaKey: true });
    const pages = offered();
    expect([...pages].sort()).toEqual([...menuPages].sort());
    expect(pages).not.toContain("Admin users");
    expect(pages).not.toContain("Transactions");
  });

  it("given an admin who cannot open Find linked records > then there is no search box, and Cmd+K still opens the palette, for pages only", () => {
    permissions.can = (p: Permission) => p !== "conversion:view";
    renderFrame();
    expect(
      within(screen.getByRole("banner")).queryByRole("searchbox"),
    ).toBeNull();
    expect(fireEvent.keyDown(document, { key: "k", metaKey: true })).toBe(
      false,
    );
    expect(screen.getByRole("dialog", { name: "Find a page" })).toBeTruthy();
    fireEvent.change(paletteBox(), { target: { value: "ORD-123456" } });
    expect(within(palette()).queryAllByRole("option")).toEqual([]);
    fireEvent.keyDown(paletteBox(), { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("given a kit dialog open over the page > then Cmd+K opens no palette over it and leaves focus in the dialog, never in the search box behind it (#5309)", () => {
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
    // The frame still keeps Cmd+K from the browser.
    expect(fireEvent.keyDown(document, { key: "k", metaKey: true })).toBe(
      false,
    );
    expect(screen.getAllByRole("dialog")).toEqual([dialog]);
    expect(document.activeElement).toBe(cancel);
    expect(document.activeElement).not.toBe(topBox());
  });

  it("given a section sheet open > then Cmd+K opens no palette over it", async () => {
    const user = userEvent.setup();
    renderFrame();
    await user.click(dock().getByRole("button", { name: "Money" }));
    const sheet = screen.getByRole("dialog", { name: "Money" });
    fireEvent.keyDown(document, { key: "k", metaKey: true });
    expect(screen.getAllByRole("dialog")).toEqual([sheet]);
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

describe("admin frame > Clear filters on a page inside the frame (#5812 review r2, L1)", () => {
  // The top bar's "Find linked records" sits inside <main>, before the page.
  // Clear filters hands focus to the page's own filter row, never to it.
  function FramedList() {
    const [frame, setFrame] = useState<string | null>(null);
    return (
      <section aria-label="Flash sales">
        <button
          type="button"
          aria-pressed={frame === "live"}
          onClick={() => setFrame(frame === "live" ? null : "live")}
        >
          Live now
        </button>
        {frame ? (
          <StateBlock
            variant="empty"
            title="No flash sales match"
            onClearFilters={() => setFrame(null)}
          />
        ) : (
          <p>Every sale</p>
        )}
      </section>
    );
  }

  function SearchedList() {
    const [search, setSearch] = useState("");
    return (
      <section aria-label="Brands">
        <div role="search" aria-label="Search brands">
          <input
            type="search"
            aria-label="Search brands"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        {search ? (
          <StateBlock
            variant="empty"
            title="No brands match"
            onClearFilters={() => setSearch("")}
          />
        ) : (
          <p>Every brand</p>
        )}
      </section>
    );
  }

  it("given a list filtered by frames alone > then focus goes to its frame, not to the top bar's search", () => {
    render(
      <AdminFrame>
        <FramedList />
      </AdminFrame>,
    );
    const live = screen.getByRole("button", { name: "Live now" });
    fireEvent.click(live);
    const clear = screen.getByRole("button", { name: "Clear filters" });
    clear.focus();
    fireEvent.click(clear);
    expect(screen.getByText("Every sale")).toBeTruthy();
    expect(document.activeElement).toBe(live);
    expect(document.activeElement).not.toBe(
      within(screen.getByRole("banner")).getByRole("searchbox", {
        name: "Find by ID, email, phone or order number",
      }),
    );
  });

  it("given a list with its own search row > then focus goes to that search box", () => {
    render(
      <AdminFrame>
        <SearchedList />
      </AdminFrame>,
    );
    const box = within(
      screen.getByRole("search", { name: "Search brands" }),
    ).getByRole("searchbox");
    fireEvent.change(box, { target: { value: "zalora" } });
    const clear = screen.getByRole("button", { name: "Clear filters" });
    clear.focus();
    fireEvent.click(clear);
    expect(screen.getByText("Every brand")).toBeTruthy();
    expect(document.activeElement).toBe(box);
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
        "Records and feesTransactionsFee structure",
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
    // A press shrinks and springs back, the app's feel (owner, 14 Nov 2026).
    // The indicator is this fill, so it changes colour and does not slide.
    expect(classes("Members")).toContain(
      "motion-safe:not-disabled:active:scale-[0.97]",
    );
    expect(classes("Members")).toContain("transition-ggc");
    expect(classes("Members")).toContain("duration-ggc-release");
    expect(classes("Money")).toContain("hover:bg-ggc-line");
  });

  // #5707 pinned that a rail pick only shows the menu. The founder (10 Dec
  // 2026) asked for each section's overview to be its default, so with the
  // section-overview piece on, a desktop pick also opens the section's first
  // page ("admin frame > a desktop rail pick opens the section's first page").
  // With the piece off, as in production until the founder adds it, this holds.
  it("given a rail pick with the section-overview piece off > then that section's menu shows and nothing navigates (#5707)", () => {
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

  it("given a rail pick, then Back to another page and Forward to this one again > then the open page's own section shows, not the old pick (review round 2 M1, sibling)", () => {
    const { rerender } = renderFrame();
    const draw = () =>
      rerender(
        <AdminFrame>
          <p>Page body</p>
        </AdminFrame>,
      );
    fireEvent.click(pane().getByRole("button", { name: "Members" }));
    expect(
      pane().getByRole("navigation", { name: "Members pages" }),
    ).toBeTruthy();

    nav.pathname = "/dashboard";
    draw();
    nav.pathname = "/withdraw";
    draw();
    expect(
      pane().getByRole("navigation", { name: "Money pages" }),
    ).toBeTruthy();
    expect(
      pane()
        .getByRole("button", { name: "Members" })
        .getAttribute("aria-pressed"),
    ).toBe("false");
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

/**
 * Founder, 10 Dec 2026: "for each big module for example, Home, Inbox, Money
 * should have their own dashboard and make it as default so when management
 * review they can do quickly review." With the section-overview piece on, a
 * pick on the desktop rail opens the section's first page the admin can open
 * (its overview where it has one) as well as its menu. The tablet rail and the
 * phone dock keep their sheets (#5707).
 */
describe("admin frame > a desktop rail pick opens the section's first page (founder, 10 Dec 2026)", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,section-overview");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("given a Money pick from Withdraw requests > then the Money overview opens and Money's menu leads with it", () => {
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Money" }));

    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/money");
    expect(
      pane().getByRole("navigation", { name: "Money pages" }).textContent,
    ).toBe(
      "MoneyMoney overviewMoney outWithdraw requestsReferral payoutsGive rewardsMyCashback contested" +
        "Records and feesTransactionsFee structure",
    );
  });

  it("given an Inbox pick > then the Inbox overview opens", () => {
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Inbox" }));

    expect(push).toHaveBeenCalledWith("/inbox");
    expect(
      pane().getByRole("navigation", { name: "Inbox pages" }).textContent,
    ).toBe("InboxInbox overviewCustomer inbox");
  });

  it("given a pick of a section with no overview > then its first page opens and its menu shows", () => {
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Members" }));

    expect(push).toHaveBeenCalledWith("/users");
    expect(
      pane().getByRole("navigation", { name: "Members pages" }),
    ).toBeTruthy();
  });

  it("given an admin without withdraw:view > then a Money pick opens the first Money page they can open, not the overview", () => {
    nav.pathname = "/dashboard";
    permissions.can = (p) => p !== "withdraw:view";
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Money" }));

    expect(push).toHaveBeenCalledWith("/referral-payouts");
  });

  it("given the Money overview open > then a Money pick shows the menu and does not open the page again", () => {
    nav.pathname = "/money";
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Money" }));

    expect(push).not.toHaveBeenCalled();
    expect(
      pane().getByRole("navigation", { name: "Money pages" }),
    ).toBeTruthy();
  });

  // CodeRabbit on #8910: the menu places a brand's own page under Brands, so
  // comparing that place with the first page made a Brands pick do nothing.
  it("given a brand's own page > then a Brands pick opens the Brands list, since a page under it is not the list itself", () => {
    nav.pathname = "/brands/brand/665f0c0ffee00000000b1001/TH";
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Brands" }));

    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/brands");
  });

  it("given a member's page that names Members as its place > then a Members pick opens the member list", () => {
    nav.pathname = "/withdraw/u3";
    function MemberPage() {
      useFramePagePlace("/users");
      return <p>Member</p>;
    }
    render(
      <AdminFrame>
        <MemberPage />
      </AdminFrame>,
    );

    fireEvent.click(pane().getByRole("button", { name: "Members" }));

    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/users");
  });

  it("given a view of the Brands page (Top brands) > then a Brands pick opens the Brands list itself, not the view", () => {
    nav.pathname = "/brands";
    nav.search = "tab=top-brands";
    renderFrame();

    fireEvent.click(pane().getByRole("button", { name: "Brands" }));

    expect(push).toHaveBeenCalledTimes(1);
    expect(push).toHaveBeenCalledWith("/brands");
  });

  it("given a tablet rail pick > then its sheet opens and nothing navigates (#5707 kept)", async () => {
    const user = userEvent.setup();
    renderFrame();

    await user.click(tabletRail().getByRole("button", { name: "Conversions" }));

    expect(screen.getByRole("dialog", { name: "Conversions" })).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it("given a phone dock pick > then its sheet opens and nothing navigates (#5707 kept)", async () => {
    const user = userEvent.setup();
    renderFrame();

    await user.click(dock().getByRole("button", { name: "Members" }));

    expect(screen.getByRole("dialog", { name: "Members" })).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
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

/** Split class names, so a check is per class and not per substring. */
const classesOf = (el: Element | null | undefined) =>
  (el?.className ?? "").split(/\s+/);

/** The phone dock (below 768px). happy-dom draws every width at once. */
function dock() {
  return within(screen.getByTestId("frame-dock"));
}

/** The side rail between 768 and 1023px. */
function tabletRail() {
  return within(screen.getByTestId("frame-rail"));
}

/** A visual viewport the test can shrink, as the on-screen keyboard does. */
class FakeViewport extends EventTarget {
  height = 800;
  scale = 1;
  resizeTo(height: number) {
    this.height = height;
    this.dispatchEvent(new Event("resize"));
  }
}

describe("admin frame > the phone dock (#5707)", () => {
  it("given the frame > then a dock fixed to the window's bottom below 768px, clear of the home bar, with four sections and More, each an icon and a label always shown", () => {
    renderFrame();
    const nav = screen.getByTestId("frame-dock");
    expect(nav.tagName).toBe("NAV");
    expect(nav.getAttribute("aria-label")).toBe("Sections");
    expect(classesOf(nav)).toEqual(
      expect.arrayContaining([
        "fixed",
        "inset-x-0",
        "bottom-0",
        "md:hidden",
        "pb-[env(safe-area-inset-bottom,0px)]",
      ]),
    );
    const buttons = dock().getAllByRole("button");
    expect(buttons.map((button) => button.textContent)).toEqual([
      "Home",
      "Money",
      "Members",
      "Brands",
      "More",
    ]);
    for (const button of buttons) {
      // The label is the name, drawn under the icon; the icon is decoration.
      expect(button.getAttribute("aria-label")).toBeNull();
      expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
        "true",
      );
      expect(button.querySelector(".sr-only")).toBeNull();
      // A 48px target at least, the width of a fifth of the dock.
      expect(classesOf(button)).toEqual(
        expect.arrayContaining(["min-h-12", "w-full"]),
      );
      expect(classesOf(button.closest("li"))).toContain("flex-1");
    }
  });

  it("given /withdraw > then Money carries the active indicator and aria-current=page, and no other dock button does", () => {
    renderFrame();
    const current = dock()
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-current") === "page");
    expect(current.map((button) => button.textContent)).toEqual(["Money"]);
    // Until motion has loaded, the pill is painted on the current button.
    // Once it has, one glide carries the same fill (#5709 M3).
    const glide = dock().queryByTestId("frame-dock-indicator");
    const onButton = current[0].querySelector("span");
    if (glide) {
      expect(classesOf(glide)).toContain("bg-ggc-accent-soft");
      expect(classesOf(onButton)).not.toContain("bg-ggc-accent-soft");
    } else {
      expect(classesOf(onButton)).toContain("bg-ggc-accent-soft");
    }
    const idle = dock().getByRole("button", { name: "Home" });
    expect(classesOf(idle.querySelector("span"))).not.toContain(
      "bg-ggc-accent-soft",
    );
    expect(classesOf(current[0])).toContain(
      "motion-safe:not-disabled:active:scale-[0.97]",
    );
  });

  it("given a page in a section under More (/conversion/held) > then More carries the indicator and aria-current=page", () => {
    nav.pathname = "/conversion/held";
    renderFrame();
    const current = dock()
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-current") === "page");
    expect(current.map((button) => button.textContent)).toEqual(["More"]);
  });

  it("given a page outside the menu (/profile) > then no dock button is current", () => {
    nav.pathname = "/profile";
    renderFrame();
    expect(
      dock()
        .getAllByRole("button")
        .some((button) => button.hasAttribute("aria-current")),
    ).toBe(false);
  });

  it("given an admin whose role opens four sections > then the dock holds the sections that role can open, in rail order, with no More", () => {
    // Home, Inbox, Money (MyCashback contested has no gate of its own) and
    // Settings (Feature status, Admin guide); no Members, no Brands.
    permissions.can = (p) => p === "dashboard:view" || p === "inbox:view";
    renderFrame();
    expect(
      dock()
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["Home", "Inbox", "Money", "Settings"]);
  });

  it("given Money from the keyboard > then a modal sheet named Money opens with focus on its first page and the open page marked current; Tab stays inside; Escape closes it and focus returns to Money", async () => {
    const user = userEvent.setup();
    renderFrame();
    const money = dock().getByRole("button", { name: "Money" });
    expect(money.getAttribute("aria-haspopup")).toBe("dialog");
    expect(money.getAttribute("aria-expanded")).toBe("false");

    money.focus();
    await user.keyboard("{Enter}");
    const sheet = screen.getByRole("dialog", { name: "Money" });
    expect(sheet.getAttribute("aria-modal")).toBe("true");
    const withdraw = within(sheet).getByRole("link", {
      name: "Withdraw requests",
    });
    expect(document.activeElement).toBe(withdraw);
    expect(withdraw.getAttribute("aria-current")).toBe("page");
    expect(
      within(sheet)
        .getByRole("link", { name: "Transactions" })
        .hasAttribute("aria-current"),
    ).toBe(false);
    expect(money.getAttribute("aria-expanded")).toBe("true");
    // Every page link is a 44px touch target.
    for (const link of within(sheet).getAllByRole("link")) {
      expect(classesOf(link)).toContain("min-h-11");
    }

    const stops = within(sheet).getAllByRole("link").length + 1; // + Close
    for (let i = 0; i < stops + 2; i += 1) {
      await user.tab();
      expect(sheet.contains(document.activeElement)).toBe(true);
    }
    await user.tab({ shift: true });
    expect(sheet.contains(document.activeElement)).toBe(true);

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Money" })).toBeNull();
    expect(document.activeElement).toBe(money);
    expect(money.getAttribute("aria-expanded")).toBe("false");
  });

  it("given More > then a sheet named More lists each section the dock has no room for under its own heading, and none of the dock's own", async () => {
    const user = userEvent.setup();
    renderFrame();
    await user.click(dock().getByRole("button", { name: "More" }));
    const sheet = screen.getByRole("dialog", { name: "More" });
    expect(
      within(sheet)
        .getAllByRole("heading", { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      "Inbox",
      "Conversions",
      "Partners",
      "Marketing",
      "Quest",
      "Store",
      "Settings",
    ]);
    expect(
      within(sheet).getByRole("link", { name: "Held conversions" }),
    ).toBeTruthy();
    expect(
      within(sheet).queryByRole("link", { name: "Withdraw requests" }),
    ).toBeNull();
  });

  it("given a link in a sheet > then following it closes the sheet", async () => {
    const user = userEvent.setup();
    renderFrame();
    await user.click(dock().getByRole("button", { name: "Money" }));
    const sheet = screen.getByRole("dialog", { name: "Money" });
    await user.click(within(sheet).getByRole("link", { name: "Transactions" }));
    expect(screen.queryByRole("dialog", { name: "Money" })).toBeNull();
  });

  it("given a link in a sheet followed from the keyboard > then focus moves to the page, not back to the dock button, and the page takes no tab stop once focus leaves it (review L2)", async () => {
    const user = userEvent.setup();
    const { container } = renderFrame();
    const money = dock().getByRole("button", { name: "Money" });
    money.focus();
    await user.keyboard("{Enter}");
    const sheet = screen.getByRole("dialog", { name: "Money" });
    within(sheet).getByRole("link", { name: "Transactions" }).focus();
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("dialog", { name: "Money" })).toBeNull();
    const main = container.querySelector("main");
    expect(document.activeElement).toBe(main);
    expect(document.activeElement).not.toBe(money);
    expect(classesOf(main)).toContain("outline-none");
    // Focusable for that one move only: a press on the page later never
    // lands on the whole panel.
    act(() => money.focus());
    expect(main?.hasAttribute("tabindex")).toBe(false);
  });

  it("given a sheet closed by Escape after a link was followed in an earlier one > then focus goes back to the dock button as usual", async () => {
    const user = userEvent.setup();
    renderFrame();
    const money = dock().getByRole("button", { name: "Money" });
    await user.click(money);
    await user.click(
      within(screen.getByRole("dialog", { name: "Money" })).getByRole("link", {
        name: "Transactions",
      }),
    );
    money.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("dialog", { name: "Money" })).toBeTruthy();
    await user.keyboard("{Escape}");
    expect(document.activeElement).toBe(money);
  });

  it("given one section's sheet > then its title is the only heading: no section heading repeats it (review L3, mutant D)", async () => {
    const user = userEvent.setup();
    renderFrame();
    await user.click(dock().getByRole("button", { name: "Money" }));
    const sheet = screen.getByRole("dialog", { name: "Money" });
    expect(within(sheet).queryAllByRole("heading", { level: 3 })).toEqual([]);
    expect(
      within(sheet)
        .getAllByRole("heading")
        .map((heading) => heading.textContent),
    ).toEqual(["Money"]);
  });

  it("given a sheet open and the address changing with no link pressed (browser Back, a swipe) > then the sheet closes (review L3, mutant A)", async () => {
    const user = userEvent.setup();
    const { rerender } = renderFrame();
    const money = dock().getByRole("button", { name: "Money" });
    await user.click(money);
    expect(screen.getByRole("dialog", { name: "Money" })).toBeTruthy();

    nav.pathname = "/transactions";
    rerender(
      <AdminFrame>
        <p>Page body</p>
      </AdminFrame>,
    );
    expect(screen.queryByRole("dialog", { name: "Money" })).toBeNull();
    expect(money.getAttribute("aria-expanded")).toBe("false");
  });

  it.each([
    ["the dock's Money", () => dock().getByRole("button", { name: "Money" })],
    [
      "the tablet rail's Money",
      () => tabletRail().getByRole("button", { name: "Money" }),
    ],
  ])(
    "given a sheet opened from %s, then Back to another page and Forward to this one again > then the sheet stays closed and focus is not pulled into it (review round 2 M1)",
    async (_, opener) => {
      const user = userEvent.setup();
      const { rerender } = renderFrame();
      const draw = () =>
        rerender(
          <AdminFrame>
            <p>Page body</p>
          </AdminFrame>,
        );
      await user.click(opener());
      expect(screen.getByRole("dialog", { name: "Money" })).toBeTruthy();

      nav.pathname = "/dashboard";
      draw();
      expect(screen.queryByRole("dialog")).toBeNull();

      nav.pathname = "/withdraw";
      draw();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(opener().getAttribute("aria-expanded")).toBe("false");
      expect(document.activeElement?.textContent).not.toBe("Withdraw requests");
    },
  );

  it("given a sheet open and only the query changing (a page's own filter) > then the sheet stays open: it belongs to the page, not to its query", async () => {
    const user = userEvent.setup();
    const { rerender } = renderFrame();
    await user.click(dock().getByRole("button", { name: "Money" }));
    nav.search = "status=pending";
    rerender(
      <AdminFrame>
        <p>Page body</p>
      </AdminFrame>,
    );
    expect(screen.getByRole("dialog", { name: "Money" })).toBeTruthy();
  });

  it.each([
    ["Cmd", { metaKey: true }],
    ["Ctrl", { ctrlKey: true }],
    ["Shift", { shiftKey: true }],
    ["Alt", { altKey: true }],
    ["the middle button", { button: 1 }],
  ])(
    "given a link in a sheet pressed with %s (open in a new tab or window) > then the sheet stays open and focus stays in it, since this tab does not navigate (review round 2 L2)",
    async (_, modifier) => {
      const user = userEvent.setup();
      const { container } = renderFrame();
      await user.click(dock().getByRole("button", { name: "Money" }));
      const sheet = screen.getByRole("dialog", { name: "Money" });
      const link = within(sheet).getByRole("link", { name: "Transactions" });
      link.focus();
      fireEvent.click(link, modifier);
      expect(screen.getByRole("dialog", { name: "Money" })).toBe(sheet);
      expect(document.activeElement).toBe(link);
      expect(document.activeElement).not.toBe(container.querySelector("main"));
    },
  );

  it("given a sheet open > then the page behind dims under the scrim token at 55%, never ink, which turns near-white in dark (#5705; the drawer it replaces had the same rule at 40%)", async () => {
    const user = userEvent.setup();
    renderFrame();
    await user.click(dock().getByRole("button", { name: "Money" }));
    const scrim = screen.getByRole("dialog", { name: "Money" }).parentElement;
    expect(classesOf(scrim)).toEqual(
      expect.arrayContaining(["bg-ggc-scrim/55", "fixed", "inset-0"]),
    );
    expect(classesOf(scrim).some((name) => name.startsWith("bg-ggc-ink"))).toBe(
      false,
    );
  });

  it("given a page that names its place while its address carries another page's query > then the dock marks the named place's section, not the query's (review L3, mutant F)", () => {
    // A brand's own page under Brands, opened with Commission's query.
    nav.pathname = "/brands/b1";
    nav.search = "tab=commission";
    function BrandPage() {
      useFramePagePlace("/brands");
      return <p>Brand</p>;
    }
    render(
      <AdminFrame>
        <BrandPage />
      </AdminFrame>,
    );
    const current = dock()
      .getAllByRole("button")
      .filter((button) => button.getAttribute("aria-current") === "page");
    expect(current.map((button) => button.textContent)).toEqual(["Brands"]);
    expect(
      tabletRail()
        .getByRole("button", { name: "Brands" })
        .getAttribute("aria-current"),
    ).toBe("page");
  });

  it("given the sheet's Close or a press on its scrim > then it closes and focus returns to the dock button", async () => {
    const user = userEvent.setup();
    renderFrame();
    const brands = dock().getByRole("button", { name: "Brands" });
    await user.click(brands);
    await user.click(
      within(screen.getByRole("dialog", { name: "Brands" })).getByRole(
        "button",
        { name: "Close" },
      ),
    );
    expect(screen.queryByRole("dialog", { name: "Brands" })).toBeNull();
    expect(document.activeElement).toBe(brands);

    await user.click(brands);
    const scrim = screen.getByRole("dialog", { name: "Brands" })
      .parentElement as HTMLElement;
    await user.click(scrim);
    expect(screen.queryByRole("dialog", { name: "Brands" })).toBeNull();
    expect(document.activeElement).toBe(brands);
  });

  it("given a tap that never focuses the button (iOS Safari) > then closing the sheet still puts focus on the dock button, not the page body", () => {
    renderFrame();
    const members = dock().getByRole("button", { name: "Members" });
    (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.click(members);
    expect(screen.getByRole("dialog", { name: "Members" })).toBeTruthy();
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(screen.queryByRole("dialog", { name: "Members" })).toBeNull();
    expect(document.activeElement).toBe(members);
  });

  it("given the dock > then the frame keeps its height plus the safe area free at the bottom below 768px, so the last row, a sticky bar and a side panel stay above it", () => {
    const { container } = renderFrame();
    const root = container.firstElementChild;
    expect(classesOf(root)).toEqual(
      expect.arrayContaining([
        "max-md:[--admin-dock-height:calc(4rem+env(safe-area-inset-bottom,0px))]",
        "pb-[var(--admin-dock-height,0px)]",
      ]),
    );
  });

  it("given the frame > then the window's root publishes the dock's height too, so a toast drawn at the body (Create brand's Undo, Markets' Cancel) clears the dock; it goes when the frame goes (review L1)", () => {
    const space =
      "max-md:[--admin-dock-height:calc(4rem+env(safe-area-inset-bottom,0px))]";
    const root = document.documentElement;
    expect(root.classList.contains(space)).toBe(false);
    const { unmount } = renderFrame();
    expect(root.classList.contains(space)).toBe(true);
    // The theme's own class on the root is left alone.
    root.classList.add("dark");
    unmount();
    expect(root.classList.contains(space)).toBe(false);
    expect(root.classList.contains("dark")).toBe(true);
    root.classList.remove("dark");
  });

  describe("the on-screen keyboard", () => {
    let viewport: FakeViewport;
    beforeEach(() => {
      viewport = new FakeViewport();
      Object.defineProperty(window, "visualViewport", {
        configurable: true,
        get: () => viewport,
      });
    });
    afterEach(() => {
      Reflect.deleteProperty(window, "visualViewport");
    });

    it("given the keyboard open over a field > then the dock hides but its space stays, so the page never changes height under the caret; the dock comes back when the keyboard goes (review L4)", () => {
      const space =
        "max-md:[--admin-dock-height:calc(4rem+env(safe-area-inset-bottom,0px))]";
      const { container } = renderFrame();
      const root = container.firstElementChild;
      const nav = screen.getByTestId("frame-dock");
      const box = screen.getByRole("searchbox", {
        name: "Find by ID, email, phone or order number",
      });

      act(() => box.focus());
      act(() => viewport.resizeTo(460));
      expect(nav.hidden).toBe(true);
      // Out of the accessibility tree too: only the desktop and tablet rails
      // are left (#5705 S6 made the desktop rail a "Sections" landmark).
      expect(screen.getAllByRole("navigation", { name: "Sections" })).toEqual([
        pane().getByRole("navigation", { name: "Sections" }),
        screen.getByTestId("frame-rail"),
      ]);
      // The frame's foot and the window's root keep the dock's space.
      expect(classesOf(root)).toEqual(
        expect.arrayContaining([space, "pb-[var(--admin-dock-height,0px)]"]),
      );
      expect(document.documentElement.classList.contains(space)).toBe(true);

      act(() => viewport.resizeTo(800));
      expect(nav.hidden).toBe(false);
      expect(classesOf(root)).toContain(space);
    });

    it("given a field focused with no keyboard (a desktop window under 768px) > then the dock stays", () => {
      renderFrame();
      const box = screen.getByRole("searchbox", {
        name: "Find by ID, email, phone or order number",
      });
      act(() => box.focus());
      expect(screen.getByTestId("frame-dock").hidden).toBe(false);
    });
  });
});

describe("admin frame > the side rail from 768 to 1023px (#5707)", () => {
  it("given a tablet width > then a sticky full-height rail of every section shows only from 768 to 1023px, the open page's section marked aria-current=page", () => {
    renderFrame();
    const rail = screen.getByTestId("frame-rail");
    expect(rail.tagName).toBe("NAV");
    expect(rail.getAttribute("aria-label")).toBe("Sections");
    expect(classesOf(rail)).toEqual(
      expect.arrayContaining([
        "hidden",
        "md:flex",
        "lg:hidden",
        "sticky",
        "top-0",
        "h-dvh",
      ]),
    );
    const sections = tabletRail()
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label"))
      // The day and night switch is the one rail button that is no section.
      .filter((label) => !label?.startsWith("Switch to "));
    expect(sections).toHaveLength(11);
    const money = tabletRail().getByRole("button", { name: "Money" });
    expect(money.getAttribute("aria-current")).toBe("page");
    expect(money.hasAttribute("aria-pressed")).toBe(false);
    expect(money.getAttribute("aria-haspopup")).toBe("dialog");
    expect(
      tabletRail()
        .getAllByRole("button")
        .filter((button) => button.getAttribute("aria-current") === "page"),
    ).toHaveLength(1);
    // Nothing to collapse: the rail is all there is at this width.
    expect(
      tabletRail().queryByRole("button", { name: "Collapse menu" }),
    ).toBeNull();
  });

  it("given a rail pick > then that section's sheet opens, nothing navigates, and Escape returns focus to the rail button", async () => {
    const user = userEvent.setup();
    renderFrame();
    const conversions = tabletRail().getByRole("button", {
      name: "Conversions",
    });
    await user.click(conversions);
    const sheet = screen.getByRole("dialog", { name: "Conversions" });
    expect(
      within(sheet).getByRole("link", { name: "Held conversions" }),
    ).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
    expect(conversions.getAttribute("aria-expanded")).toBe("true");

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "Conversions" })).toBeNull();
    expect(document.activeElement).toBe(conversions);
  });
});

describe("admin frame > 1024px and up stay as they are (#5707)", () => {
  it("given a desktop width > then today's rail-and-menu pane shows from 1024px, the rail keeps aria-pressed, and the old phone menu button and drawer are gone", () => {
    renderFrame();
    const desktopPane = pane()
      .getByRole("navigation", { name: "Money pages" })
      .closest("div.sticky");
    expect(classesOf(desktopPane)).toEqual(
      expect.arrayContaining(["sticky", "top-0", "hidden", "h-dvh", "lg:flex"]),
    );
    expect(
      pane()
        .getByRole("button", { name: "Money" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.queryByRole("button", { name: "Open menu" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

/**
 * #5709 M2: the frame is the kit's motion root. Every page in it hears the
 * device's reduced-motion setting through motion, and the section sheets
 * (More included) rise on a phone and slide from the start edge on a tablet,
 * then drop away when closed, with focus back on the button at once.
 */
describe("admin frame > motion (#5709 M2)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function ConfigProbe() {
    const { reducedMotion } = useContext(MotionConfigContext);
    return <p data-testid="motion-config">{reducedMotion}</p>;
  }

  async function renderMovingFrame() {
    render(
      <AdminFrame>
        <ConfigProbe />
        <MotionReadyProbe />
      </AdminFrame>,
    );
    await waitForMotion();
  }

  it("given the frame > then every page in it reads motion's reducedMotion user setting, and the kit's motion loads", async () => {
    await renderMovingFrame();
    expect(screen.getByTestId("motion-config").textContent).toBe("user");
  });

  it("given a phone and More > then its sheet rises from the bottom edge; closed, focus is on More at once and the leaving sheet is inert until it has dropped away", async () => {
    stubMedia({ wide: false });
    await renderMovingFrame();
    const more = dock().getByRole("button", { name: "More" });
    more.focus();
    fireEvent.click(more);
    const sheet = screen.getByRole("dialog", { name: "More" });
    expect(sheet.style.transform).toBe("translateY(100%)");
    await waitFor(() => expect(sheet.style.transform).toBe("none"), {
      timeout: 5000,
    });

    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(more).toHaveFocus();
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("dialog", { name: "More" })).toBeNull();
    expect(sheet.parentElement?.hasAttribute("inert")).toBe(true);
    await waitFor(() => expect(sheet.isConnected).toBe(false), {
      timeout: 5000,
    });
    expect(more).toHaveFocus();
  });

  it("given a sheet opened again while the last one, left by a link, still drops away > then it is a new sheet: Escape puts focus back on the dock button, not on the page", async () => {
    await renderMovingFrame();
    const money = dock().getByRole("button", { name: "Money" });
    money.focus();
    fireEvent.click(money);
    const leaving = screen.getByRole("dialog", { name: "Money" });
    fireEvent.click(
      within(leaving).getByRole("link", { name: "Transactions" }),
    );
    expect(leaving.isConnected).toBe(true);

    money.focus();
    fireEvent.click(money);
    const sheet = screen.getByRole("dialog", { name: "Money" });
    expect(sheet).not.toBe(leaving);
    act(() => {
      fireEvent.keyDown(document, { key: "Escape" });
    });
    expect(money).toHaveFocus();
  });

  it("given a tablet's rail pick > then the section's sheet slides in from the start edge", async () => {
    stubMedia({ wide: true });
    await renderMovingFrame();
    fireEvent.click(tabletRail().getByRole("button", { name: "Money" }));
    const sheet = screen.getByRole("dialog", { name: "Money" });
    expect(sheet.style.transform).toBe("translateX(-100%)");
  });
});

describe("admin frame > the browser bar (#5705)", () => {
  function FrameDrawnProbe() {
    return <output>{useIsFrameDrawn() ? "frame drawn" : "no frame"}</output>;
  }

  it("given the frame mounted > then it counts as drawn for the browser bar, and stops when it unmounts", () => {
    const probe = render(<FrameDrawnProbe />);
    expect(probe.container.textContent).toBe("no frame");

    const frame = renderFrame();
    expect(probe.container.textContent).toBe("frame drawn");

    frame.unmount();
    expect(probe.container.textContent).toBe("no frame");
  });
});

describe("admin frame > keyboard and screen-reader paths (#5705 S6)", () => {
  /** The frame's root, which holds the rails, the page and the dock. */
  const frameRoot = (container: HTMLElement) =>
    container.firstElementChild as HTMLElement;

  it('given a desktop width > then the rail sits inside <nav aria-label="Sections">: the home link, every section and the collapse button are in it, and the section menu is beside it, not in it', () => {
    renderFrame();
    const rail = pane().getByRole("navigation", { name: "Sections" });
    expect(
      within(rail).getByRole("link", { name: "GoGoCash admin home" }),
    ).toBeTruthy();
    const sections = within(rail)
      .getAllByRole("button")
      .filter((button) => button.hasAttribute("aria-pressed"))
      .map((button) => button.getAttribute("aria-label"));
    expect(sections).toHaveLength(11);
    expect(
      within(rail).getByRole("button", { name: "Collapse menu" }),
    ).toBeTruthy();
    const menu = pane().getByRole("navigation", { name: "Money pages" });
    expect(rail.contains(menu)).toBe(false);
    // Every frame part a section is picked in is a "Sections" landmark: the
    // desktop rail, the tablet rail and the phone dock, one shown per width.
    expect(screen.getAllByRole("navigation", { name: "Sections" })).toEqual([
      rail,
      screen.getByTestId("frame-rail"),
      screen.getByTestId("frame-dock"),
    ]);
  });

  it("given the frame > then the first Tab stop is Skip to content, drawn only while it has focus and under the mock banner's inset, and it points at the page's main", async () => {
    const user = userEvent.setup();
    const { container } = renderFrame();
    await user.tab();
    const skip = screen.getByRole("link", { name: "Skip to content" });
    expect(document.activeElement).toBe(skip);
    const main = container.querySelector("main") as HTMLElement;
    expect(main.id).not.toBe("");
    expect(skip.getAttribute("href")).toBe(`#${main.id}`);
    expect(classesOf(skip)).toEqual(
      expect.arrayContaining([
        "sr-only",
        "focus:not-sr-only",
        "focus:fixed",
        "focus:top-[calc(var(--app-top-inset,0px)+0.5rem)]",
        "focus:h-9",
      ]),
    );
  });

  it("given Skip to content pressed from the keyboard > then focus moves to main, the next Tab lands on the first control inside it, and main takes no tab stop once focus leaves it", async () => {
    const user = userEvent.setup();
    const { container } = renderFrame();
    const main = container.querySelector("main") as HTMLElement;
    await user.tab();
    await user.keyboard("{Enter}");
    expect(document.activeElement).toBe(main);
    // The address keeps no #fragment: the move is focus, not a jump.
    expect(window.location.hash).toBe("");

    await user.tab();
    expect(document.activeElement).not.toBe(main);
    expect(main.contains(document.activeElement)).toBe(true);
    expect(main.hasAttribute("tabindex")).toBe(false);
  });

  it("given Skip to content clicked > then focus moves to main as well", async () => {
    const user = userEvent.setup();
    const { container } = renderFrame();
    await user.click(screen.getByRole("link", { name: "Skip to content" }));
    expect(document.activeElement).toBe(container.querySelector("main"));
  });

  it("given a sheet open from the dock > then the frame behind it (skip link, rails, page and dock) is inert and the sheet is not; Escape lifts it and focus returns to the dock button", async () => {
    const user = userEvent.setup();
    const { container } = renderFrame();
    const root = frameRoot(container);
    expect(root.hasAttribute("inert")).toBe(false);

    const money = dock().getByRole("button", { name: "Money" });
    money.focus();
    await user.keyboard("{Enter}");
    const sheet = screen.getByRole("dialog", { name: "Money" });
    expect(root.hasAttribute("inert")).toBe(true);
    expect(sheet.closest("[inert]")).toBeNull();
    for (const part of [
      screen.getByRole("link", { name: "Skip to content" }),
      pane().getByRole("navigation", { name: "Sections" }),
      screen.getByTestId("frame-rail"),
      container.querySelector("main"),
      screen.getByTestId("frame-dock"),
    ]) {
      expect(part?.closest("[inert]")).toBe(root);
    }

    await user.keyboard("{Escape}");
    expect(root.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(money);
  });

  it("given a link in an open sheet followed from the keyboard > then the frame is no longer inert and focus is on its main", async () => {
    const user = userEvent.setup();
    const { container } = renderFrame();
    const money = dock().getByRole("button", { name: "Money" });
    money.focus();
    await user.keyboard("{Enter}");
    const sheet = screen.getByRole("dialog", { name: "Money" });
    within(sheet).getByRole("link", { name: "Transactions" }).focus();
    await user.keyboard("{Enter}");

    expect(frameRoot(container).hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(container.querySelector("main"));
  });

  it("given an open sheet whose section the admin loses (a role change) > then the sheet goes and the frame is not left inert", async () => {
    const user = userEvent.setup();
    const { container, rerender } = renderFrame();
    await user.click(dock().getByRole("button", { name: "Brands" }));
    expect(screen.getByRole("dialog", { name: "Brands" })).toBeTruthy();
    expect(frameRoot(container).hasAttribute("inert")).toBe(true);

    // The four-section role above: no Brands anywhere in the frame.
    permissions.can = (p) => p === "dashboard:view" || p === "inbox:view";
    rerender(
      <AdminFrame>
        <p>Page body</p>
      </AdminFrame>,
    );
    expect(screen.queryByRole("button", { name: "Brands" })).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(frameRoot(container).hasAttribute("inert")).toBe(false);
  });

  it("given a sheet open from the tablet rail > then Tab and Shift+Tab never leave it, never reaching the skip link, a rail or the page behind; Escape returns focus to the rail button", async () => {
    const user = userEvent.setup();
    const { container } = renderFrame();
    const root = frameRoot(container);
    const brands = tabletRail().getByRole("button", { name: "Brands" });
    brands.focus();
    await user.keyboard("{Enter}");
    const sheet = screen.getByRole("dialog", { name: "Brands" });
    expect(root.hasAttribute("inert")).toBe(true);

    const stops = within(sheet).getAllByRole("link").length + 1; // + Close
    for (let i = 0; i < stops * 2 + 1; i += 1) {
      await user.tab();
      expect(sheet.contains(document.activeElement)).toBe(true);
      expect(root.contains(document.activeElement)).toBe(false);
    }
    for (let i = 0; i < stops * 2 + 1; i += 1) {
      await user.tab({ shift: true });
      expect(sheet.contains(document.activeElement)).toBe(true);
      expect(root.contains(document.activeElement)).toBe(false);
    }

    await user.keyboard("{Escape}");
    expect(root.hasAttribute("inert")).toBe(false);
    expect(document.activeElement).toBe(brands);
  });
});

describe("admin frame > the dock steps aside for a save bar (#5705 P1-6)", () => {
  function Page({ changes }: { changes: number }) {
    return (
      <UnsavedBar
        changes={changes}
        saveWhat="stock"
        onSave={() => {}}
        onDiscard={() => {}}
      />
    );
  }
  const frameWith = (changes: number) => (
    <AdminFrame>
      <Page changes={changes} />
    </AdminFrame>
  );

  it("given an UnsavedBar on the page > then the dock is hidden and the dock's space is 0, and both come back when the bar goes", () => {
    const { rerender } = render(frameWith(0));
    expect(screen.getByTestId("frame-dock").hidden).toBe(false);
    expect(document.documentElement.className).toContain("calc(4rem");
    rerender(frameWith(2));
    expect(screen.getByTestId("frame-dock").hidden).toBe(true);
    expect(document.documentElement.className).toContain(
      "max-md:[--admin-dock-height:0px]",
    );
    expect(document.documentElement.className).not.toContain("calc(4rem");
    rerender(frameWith(0));
    expect(screen.getByTestId("frame-dock").hidden).toBe(false);
    expect(document.documentElement.className).toContain("calc(4rem");
  });

  it("given Create brand's bar, which shows for the whole flow > then the dock stays and keeps its space (review r1 L4)", () => {
    render(
      <AdminFrame>
        <CreateBar
          title="Type the brand name to create"
          line="Creates the brand."
          action="Create brand"
          disabled
          busy={false}
          onAction={() => {}}
          onCancel={() => {}}
        />
      </AdminFrame>,
    );
    expect(screen.getByRole("region", { name: "Next step" })).toBeTruthy();
    expect(screen.getByTestId("frame-dock").hidden).toBe(false);
    expect(document.documentElement.className).toContain("calc(4rem");
    expect(document.documentElement.className).not.toContain(
      "max-md:[--admin-dock-height:0px]",
    );
  });
});
