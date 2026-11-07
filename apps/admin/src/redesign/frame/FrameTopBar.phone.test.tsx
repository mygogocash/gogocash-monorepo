// @vitest-environment happy-dom
/**
 * The top bar on a phone (#5707, UX review P1-4 and P1-5): one row below
 * 640px (the last crumb, a search icon, the avatar), the search opening full
 * width on a tap, and the search box saying what it finds. Desktop and tablet
 * keep the bar as drawn.
 *
 * happy-dom draws no layout, so the width rules are pinned as the classes that
 * carry them; the width harness proves the pixels (360, 390 and 768).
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

const push = vi.fn();
const nav = { pathname: "/withdraw" };
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  usePathname: () => nav.pathname,
}));
vi.mock("next-auth/react", () => ({
  useSession: () => ({
    data: { user: { name: "Admin", email: "admin@gogocash.co" } },
  }),
  signOut: vi.fn(),
}));
vi.mock("@/lib/api", () => ({
  apiClient: {
    logoutBffAdminSession: vi.fn(),
    logoutDirectAdminSession: vi.fn(),
  },
}));
vi.mock("@/lib/adminDirectApi", () => ({
  isAdminDirectApiEnabled: () => false,
}));
vi.mock("@/lib/adminResponsive", () => ({
  publishAdminHeaderBottom: vi.fn(),
}));

import FrameTopBar, { FrameBreadcrumb } from "./FrameTopBar";

/** The box's name: "order number" in full, since a screen reader reads "no." as the word "no" (review L5). */
const FIND = "Find by ID, email, phone or order number";
/** The placeholder from 640px, where the box is 180 to 300px wide. */
const PLACEHOLDER_WIDE = "Find by ID, email, phone or order no.";
/** The placeholder in the phone row, which a 360px window cut at "…or ord…" (review L5). */
const PLACEHOLDER_PHONE = "ID, email, phone or order no.";

class FakeResizeObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function topBar(showSearch: boolean) {
  return (
    <FrameTopBar
      breadcrumb={<FrameBreadcrumb trail={["Money", "Payouts", "Withdraw"]} />}
      showSearch={showSearch}
    />
  );
}

function renderBar(showSearch = true) {
  const view = render(topBar(showSearch));
  return {
    ...view,
    /** The admin lands on another page: the frame keeps the bar mounted. */
    goTo(pathname: string) {
      nav.pathname = pathname;
      view.rerender(topBar(showSearch));
    },
  };
}

const classesOf = (el: Element | null | undefined) =>
  Array.from(el?.classList ?? []);
const bar = () => screen.getByRole("banner");
const box = () => within(bar()).getByRole("searchbox", { name: FIND });
/** The search part of the bar: the form's wrapper. */
const searchPart = () => box().closest("form")?.parentElement as HTMLElement;
const crumbsPart = () =>
  screen.getByRole("navigation", { name: "Breadcrumb" }).parentElement;
const openSearch = () =>
  within(bar()).getByRole("button", { name: "Open search" });
const avatar = () =>
  within(bar()).getByRole("button", { name: "Open account menu" });
const accountPart = () => avatar().parentElement as HTMLElement;
const closeSearch = () =>
  within(bar()).getByRole("button", { name: "Close search" });
/** The ⌘K hint inside the box. */
const shortcutHint = () =>
  within(searchPart()).getByText("⌘").parentElement as HTMLElement;

beforeEach(() => {
  nav.pathname = "/withdraw";
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("top bar > what the search says it finds (P1-4)", () => {
  it("given the box > then its placeholder and its name both say what it finds, the name with no abbreviation", () => {
    renderBar();
    expect(box().getAttribute("placeholder")).toBe(PLACEHOLDER_WIDE);
    expect(box().getAttribute("aria-label")).toBe(FIND);
    expect(screen.queryByPlaceholderText("Search members, orders")).toBeNull();
  });

  it("given the phone row opened > then the placeholder is the short one that fits a 360px row, and the name does not change (review L5)", () => {
    renderBar();
    fireEvent.click(openSearch());
    expect(box().getAttribute("placeholder")).toBe(PLACEHOLDER_PHONE);
    expect(box().getAttribute("aria-label")).toBe(FIND);
    fireEvent.click(closeSearch());
    expect(box().getAttribute("placeholder")).toBe(PLACEHOLDER_WIDE);
  });

  it("given the form > then it keeps its own name as a landmark", () => {
    renderBar();
    expect(
      within(bar()).getByRole("search", { name: "Find linked records" }),
    ).toBeTruthy();
  });
});

describe("top bar > one row below 640px (P1-5)", () => {
  it("given the bar > then it wraps only from 640px, never below", () => {
    renderBar();
    const classes = classesOf(bar());
    expect(classes).toContain("max-sm:flex-nowrap");
    expect(classes).toContain("sm:flex-wrap");
    expect(classes).not.toContain("flex-wrap");
  });

  it("given a trail of three > then only the last crumb shows below 640px, the earlier ones and their arrows hidden there", () => {
    renderBar();
    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    const parts = Array.from(trail.children);
    expect(parts).toHaveLength(3);
    expect(classesOf(parts[0])).toContain("max-sm:hidden");
    expect(classesOf(parts[1])).toContain("max-sm:hidden");
    expect(classesOf(parts[2])).not.toContain("max-sm:hidden");
    // The page's own name is still the one marked as current.
    expect(
      within(trail).getByText("Withdraw").getAttribute("aria-current"),
    ).toBe("page");
  });

  it('given a trail of three > then the last crumb\'s own arrow is hidden below 640px too, so the phone bar reads "Withdraw", not "› Withdraw" (review M1, mutant R1)', () => {
    renderBar();
    const trail = screen.getByRole("navigation", { name: "Breadcrumb" });
    const last = Array.from(trail.children)[2];
    const arrow = last.querySelector("svg");
    expect(arrow).not.toBeNull();
    expect(classesOf(arrow)).toContain("max-sm:hidden");
    // From 640px every arrow still shows, as drawn.
    for (const svg of Array.from(trail.querySelectorAll("svg"))) {
      expect(classesOf(svg)).not.toContain("hidden");
      expect(classesOf(svg)).not.toContain("sm:hidden");
    }
  });

  it("given the search icon > then it is a 44px target below 640px, and the avatar beside it is 44px too (review M1 mutant R5, L4)", () => {
    renderBar();
    for (const el of [openSearch(), avatar()]) {
      expect(classesOf(el)).toContain("max-sm:h-11");
      expect(classesOf(el)).toContain("max-sm:w-11");
    }
    expect(classesOf(avatar())).toContain("max-sm:flex-[0_0_44px]");
    fireEvent.click(openSearch());
    expect(classesOf(closeSearch())).toContain("max-sm:h-11");
    expect(classesOf(closeSearch())).toContain("max-sm:w-11");
  });

  it("given the box below 640px > then the ⌘K hint is hidden, so it never sits on the text in the narrow box (review M1, mutant R2)", () => {
    renderBar();
    fireEvent.click(openSearch());
    expect(classesOf(shortcutHint())).toContain("max-sm:hidden");
    expect(classesOf(shortcutHint())).toContain("inline-flex");
    // The box gives back the hint's room only where the hint is hidden.
    expect(classesOf(box())).toContain("max-sm:pr-3");
    expect(classesOf(box())).toContain("pr-12");
  });

  it("given the search box > then it is hidden below 640px until the icon is pressed", () => {
    renderBar();
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
    expect(classesOf(openSearch())).toContain("sm:hidden");
    expect(openSearch().getAttribute("aria-expanded")).toBe("false");
  });

  it("given the search icon pressed > then the search takes the whole row, the crumb and avatar step aside and the box has focus", () => {
    renderBar();
    fireEvent.click(openSearch());
    expect(classesOf(searchPart())).not.toContain("max-sm:hidden");
    expect(classesOf(searchPart())).toContain("max-sm:flex-1");
    expect(classesOf(crumbsPart())).toContain("max-sm:hidden");
    expect(classesOf(accountPart())).toContain("max-sm:hidden");
    expect(document.activeElement).toBe(box());
    expect(
      within(bar())
        .queryByRole("button", { name: "Open search" })
        ?.getAttribute("aria-expanded") ?? "true",
    ).toBe("true");
  });

  it("given the open search > then Close search puts the bar back and focus returns to the search icon", () => {
    renderBar();
    fireEvent.click(openSearch());
    fireEvent.click(
      within(bar()).getByRole("button", { name: "Close search" }),
    );
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
    expect(classesOf(crumbsPart())).not.toContain("max-sm:hidden");
    expect(classesOf(accountPart())).not.toContain("max-sm:hidden");
    expect(document.activeElement).toBe(openSearch());
  });

  it("given the open search > then Escape closes it with focus back on the search icon", () => {
    renderBar();
    fireEvent.click(openSearch());
    fireEvent.keyDown(box(), { key: "Escape" });
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
    expect(document.activeElement).toBe(openSearch());
  });

  it("given a query sent from the open search > then Find linked records opens with it, the bar returns to one row and focus lands on the search icon, not the page body (review L1, mutant T7)", () => {
    renderBar();
    fireEvent.click(openSearch());
    fireEvent.change(box(), { target: { value: " ORD-1 " } });
    fireEvent.submit(box().closest("form") as HTMLFormElement);
    expect(push).toHaveBeenCalledWith("/ops-search?q=ORD-1");
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
    // The box is display:none below 640px now, so focus left on it would
    // fall to the page body.
    expect(document.activeElement).toBe(openSearch());
    expect(document.activeElement).not.toBe(document.body);
  });

  it("given a query sent from the box on a wide window > then the box keeps focus, since it stays drawn there", () => {
    renderBar();
    box().focus();
    fireEvent.change(box(), { target: { value: "ORD-2" } });
    fireEvent.submit(box().closest("form") as HTMLFormElement);
    expect(push).toHaveBeenCalledWith("/ops-search?q=ORD-2");
    expect(document.activeElement).toBe(box());
  });

  it("given the open search and then another page > then the row closes, so the new page's crumb and the avatar show (review L3)", () => {
    const view = renderBar();
    fireEvent.click(openSearch());
    expect(classesOf(crumbsPart())).toContain("max-sm:hidden");
    view.goTo("/members");
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
    expect(classesOf(crumbsPart())).not.toContain("max-sm:hidden");
    expect(classesOf(accountPart())).not.toContain("max-sm:hidden");
    expect(openSearch().getAttribute("aria-expanded")).toBe("false");
    // Coming back to the first page does not open it again.
    view.goTo("/withdraw");
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
  });

  it("given the search closed and then another page > then nothing changes and focus is not moved", () => {
    const view = renderBar();
    box().focus();
    view.goTo("/members");
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
    expect(document.activeElement).toBe(box());
  });

  it("given Cmd+K on a phone window > then the search opens and takes focus", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    renderBar();
    act(() => {
      fireEvent.keyDown(document, { key: "k", metaKey: true });
    });
    expect(classesOf(searchPart())).not.toContain("max-sm:hidden");
    expect(document.activeElement).toBe(box());
  });

  it("given another page and then Cmd+K on a phone window > then the row opens on that page, and the icon's press does too (review L3, its sibling)", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const view = renderBar();
    view.goTo("/members");
    act(() => {
      fireEvent.keyDown(document, { key: "k", metaKey: true });
    });
    expect(classesOf(searchPart())).not.toContain("max-sm:hidden");
    expect(document.activeElement).toBe(box());
    fireEvent.click(closeSearch());
    view.goTo("/offers");
    fireEvent.click(openSearch());
    expect(classesOf(searchPart())).not.toContain("max-sm:hidden");
    expect(document.activeElement).toBe(box());
  });

  it("given Cmd+K with no matchMedia > then the bar is taken for a phone's and the row opens, which is harmless on a wide window (review L6)", () => {
    vi.stubGlobal("matchMedia", undefined);
    renderBar();
    act(() => {
      fireEvent.keyDown(document, { key: "k", metaKey: true });
    });
    expect(classesOf(searchPart())).not.toContain("max-sm:hidden");
    expect(document.activeElement).toBe(box());
  });

  it("given Cmd+K on a wide window > then the box takes focus and the bar's state does not change", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    renderBar();
    act(() => {
      fireEvent.keyDown(document, { key: "k", metaKey: true });
    });
    expect(document.activeElement).toBe(box());
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
  });

  it("given an admin with no search > then there is no search icon and no search box", () => {
    renderBar(false);
    expect(within(bar()).queryByRole("button", { name: "Open search" })).toBe(
      null,
    );
    expect(within(bar()).queryByRole("searchbox")).toBeNull();
  });
});

describe("top bar > from 640px nothing changes (P1-5)", () => {
  it("given the bar > then only the two phone controls are hidden from 640px: Open search and Close search (review M1, mutant R3)", () => {
    renderBar();
    fireEvent.click(openSearch());
    const hiddenFromSm = Array.from(bar().querySelectorAll("*")).filter((el) =>
      el.classList.contains("sm:hidden"),
    );
    expect(hiddenFromSm).toEqual([openSearch(), closeSearch()]);
  });

  it("given the box from 640px > then it keeps the board's width: 0 1 300px with a 180px minimum (review M1, mutant R6)", () => {
    renderBar();
    const classes = classesOf(searchPart());
    expect(classes).toContain("sm:min-w-45");
    expect(classes).toContain("sm:flex-[0_1_300px]");
    expect(classes).toContain("sm:w-auto");
    expect(classesOf(box())).toContain("h-9");
  });

  it("given the avatar from 640px > then it stays the drawn 36px button", () => {
    renderBar();
    const classes = classesOf(avatar());
    expect(classes).toContain("h-9");
    expect(classes).toContain("w-9");
    expect(classes).toContain("flex-[0_0_36px]");
  });
});
