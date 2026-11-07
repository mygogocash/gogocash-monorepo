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
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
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

const FIND = "Find by ID, email, phone or order no.";

class FakeResizeObserver {
  observe() {}
  disconnect() {}
  unobserve() {}
}

function renderBar(showSearch = true) {
  return render(
    <FrameTopBar
      breadcrumb={<FrameBreadcrumb trail={["Money", "Payouts", "Withdraw"]} />}
      showSearch={showSearch}
    />,
  );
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
const accountPart = () =>
  within(bar()).getByRole("button", { name: "Open account menu" })
    .parentElement as HTMLElement;

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("top bar > what the search says it finds (P1-4)", () => {
  it("given the box > then its placeholder and its name both say what it finds", () => {
    renderBar();
    expect(box().getAttribute("placeholder")).toBe(FIND);
    expect(box().getAttribute("aria-label")).toBe(FIND);
    expect(screen.queryByPlaceholderText("Search members, orders")).toBeNull();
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

  it("given a query sent from the open search > then Find linked records opens with it and the bar returns to one row", () => {
    renderBar();
    fireEvent.click(openSearch());
    fireEvent.change(box(), { target: { value: " ORD-1 " } });
    fireEvent.submit(box().closest("form") as HTMLFormElement);
    expect(push).toHaveBeenCalledWith("/ops-search?q=ORD-1");
    expect(classesOf(searchPart())).toContain("max-sm:hidden");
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
