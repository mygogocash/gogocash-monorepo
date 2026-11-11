// @vitest-environment happy-dom
/**
 * The top bar on a phone (#5707, UX review P1-4 and P1-5): one row below
 * 640px (the last crumb, a search icon, the avatar), the search icon opening
 * the command palette (#5796, which fills the window there), and the search
 * box saying what it finds. Desktop and tablet keep the bar as drawn.
 *
 * happy-dom draws no layout, so the width rules are pinned as the classes that
 * carry them; the width harness proves the pixels (360, 390 and 768). The
 * palette itself, Cmd+K and where focus goes when it closes are AdminFrame's
 * (AdminFrame.test.tsx).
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

class FakeResizeObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

const onOpenPalette = vi.fn();

function topBar(showSearch: boolean) {
  return (
    <FrameTopBar
      breadcrumb={<FrameBreadcrumb trail={["Money", "Payouts", "Withdraw"]} />}
      showSearch={showSearch}
      onOpenPalette={onOpenPalette}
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

  it("given the search icon pressed > then no search row opens, so the box keeps its one placeholder and its name (#5796: the icon opens the palette)", () => {
    renderBar();
    fireEvent.click(openSearch());
    expect(box().getAttribute("placeholder")).toBe(PLACEHOLDER_WIDE);
    expect(box().getAttribute("aria-label")).toBe(FIND);
    expect(
      screen.queryByPlaceholderText("ID, email, phone or order no."),
    ).toBeNull();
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
  });

  it("given the box > then it is never drawn below 640px, not even after the search icon is pressed, so its ⌘K hint never shows on a phone (review M1, mutant R2; #5796)", () => {
    renderBar();
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
    fireEvent.click(openSearch());
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
    // The hint sits in the box, so it is hidden with it.
    expect(searchPart().contains(shortcutHint())).toBe(true);
    expect(classesOf(shortcutHint())).toContain("inline-flex");
    expect(classesOf(box())).toContain("pr-12");
  });

  it("given the search icon > then it shows below 640px only and says it opens a dialog", () => {
    renderBar();
    expect(classesOf(openSearch())).toContain("sm:hidden");
    expect(openSearch().getAttribute("aria-haspopup")).toBe("dialog");
    expect(openSearch().hasAttribute("aria-expanded")).toBe(false);
  });

  it("given the search icon pressed > then it asks for the palette with nothing typed and takes focus itself, so the palette's Escape and Close come back to it; the crumb and avatar stay (#5796)", () => {
    renderBar();
    fireEvent.click(openSearch());
    expect(onOpenPalette).toHaveBeenCalledTimes(1);
    expect(onOpenPalette).toHaveBeenCalledWith("");
    // A tap does not focus a button in Safari: the icon focuses itself first,
    // so the palette reads it as its opener.
    expect(document.activeElement).toBe(openSearch());
    expect(classesOf(crumbsPart())).not.toContain("max-sm:hidden");
    expect(classesOf(accountPart())).not.toContain("max-sm:hidden");
    expect(push).not.toHaveBeenCalled();
  });

  it("given the bar > then it has no Close search button: the palette's own Close puts it away", () => {
    renderBar();
    expect(
      within(bar()).queryByRole("button", { name: "Close search" }),
    ).toBeNull();
  });

  it("given typing, Enter, a click or the down arrow in the box > then the palette is asked to open with what was typed, and the bar itself never navigates (#5796)", () => {
    renderBar();
    fireEvent.change(box(), { target: { value: "O" } });
    expect(onOpenPalette).toHaveBeenLastCalledWith("O");
    expect(box()).toHaveValue("");
    fireEvent.submit(box().closest("form") as HTMLFormElement);
    expect(onOpenPalette).toHaveBeenLastCalledWith("");
    fireEvent.click(box());
    fireEvent.keyDown(box(), { key: "ArrowDown" });
    expect(onOpenPalette).toHaveBeenCalledTimes(4);
    expect(push).not.toHaveBeenCalled();
  });

  it("given the search closed and then another page > then nothing changes and focus is not moved", () => {
    const view = renderBar();
    box().focus();
    view.goTo("/members");
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
    expect(document.activeElement).toBe(box());
  });

  it.each([
    ["a phone window", () => ({ matches: true })],
    ["a wide window", () => ({ matches: false })],
    ["no matchMedia", undefined],
  ])(
    "given Cmd+K on %s > then the bar leaves the key to the frame: it opens no row and moves no focus (#5796)",
    (_name, matchMedia) => {
      vi.stubGlobal("matchMedia", matchMedia);
      renderBar();
      let unhandled = false;
      act(() => {
        unhandled = fireEvent.keyDown(document, { key: "k", metaKey: true });
      });
      expect(unhandled).toBe(true);
      expect(onOpenPalette).not.toHaveBeenCalled();
      expect(classesOf(searchPart())).toContain("max-sm:hidden");
      expect(document.activeElement).not.toBe(box());
    },
  );

  it("given an admin with no search > then there is no search icon and no search box", () => {
    renderBar(false);
    expect(within(bar()).queryByRole("button", { name: "Open search" })).toBe(
      null,
    );
    expect(within(bar()).queryByRole("searchbox")).toBeNull();
  });
});

describe("top bar > from 640px nothing changes (P1-5)", () => {
  it("given the bar > then only the phone's search icon is hidden from 640px (review M1, mutant R3)", () => {
    renderBar();
    fireEvent.click(openSearch());
    const hiddenFromSm = Array.from(bar().querySelectorAll("*")).filter((el) =>
      el.classList.contains("sm:hidden"),
    );
    expect(hiddenFromSm).toEqual([openSearch()]);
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

describe("top bar > the search box and an input method (IME, #5796 review L2)", () => {
  it("given a word composed in an input method (Japanese, Vietnamese) > then the palette opens once, at the end, with the word, never part-way", () => {
    renderBar();
    fireEvent.compositionStart(box());
    fireEvent.change(box(), { target: { value: "k" } });
    fireEvent.change(box(), { target: { value: "ka" } });
    // Part-way the method holds the word in the box, and the box keeps it.
    expect(onOpenPalette).not.toHaveBeenCalled();
    expect(box()).toHaveValue("ka");
    fireEvent.compositionEnd(box());
    expect(onOpenPalette).toHaveBeenCalledTimes(1);
    expect(onOpenPalette).toHaveBeenCalledWith("ka");
    expect(box()).toHaveValue("");
  });

  it("given a composition that has ended > then the next character opens the palette as before", () => {
    renderBar();
    fireEvent.compositionStart(box());
    fireEvent.change(box(), { target: { value: "ka" } });
    fireEvent.compositionEnd(box());
    onOpenPalette.mockClear();
    fireEvent.change(box(), { target: { value: "x" } });
    expect(onOpenPalette).toHaveBeenCalledTimes(1);
    expect(onOpenPalette).toHaveBeenCalledWith("x");
  });

  it.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229", { keyCode: 229 }],
  ])(
    "given the down arrow that steers the input method (%s) > then the palette stays shut and the key is the method's",
    (_name, init) => {
      renderBar();
      expect(fireEvent.keyDown(box(), { key: "ArrowDown", ...init })).toBe(
        true,
      );
      expect(onOpenPalette).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["isComposing", { isComposing: true }],
    ["keyCode 229", { keyCode: 229 }],
  ])(
    "given the Enter that confirms a word (%s) > then the palette stays shut and the form is kept from submitting",
    (_name, init) => {
      renderBar();
      // Safari ends the composition before this Enter, so the form would
      // submit: the key's default is cancelled.
      expect(fireEvent.keyDown(box(), { key: "Enter", ...init })).toBe(false);
      expect(onOpenPalette).not.toHaveBeenCalled();
    },
  );

  it("given an Enter outside any composition > then the key is left alone, so the form submits as before", () => {
    renderBar();
    expect(fireEvent.keyDown(box(), { key: "Enter" })).toBe(true);
  });
});
