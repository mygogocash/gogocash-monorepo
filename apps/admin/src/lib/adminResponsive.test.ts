// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ADMIN_CONTENT_OVERLAY_CLASS,
  ADMIN_DOCK_CONTENT_PAD_CLASS,
  ADMIN_HEADER_BOTTOM_CSS_VAR,
  ADMIN_SIDEBAR_RIGHT_CSS_VAR,
  ADMIN_OVERLAY_GAP_CLASS,
  ADMIN_SUBNAV_SCROLL_CLASS,
  ADMIN_SUBNAV_TAB_CLASS,
  ADMIN_TABLE_SCROLL_CLASS,
  publishAdminHeaderBottom,
  publishAdminSidebarRight,
  scrollAdminSubnavTabIntoView,
} from "./adminResponsive";

describe("ADMIN_TABLE_SCROLL_CLASS", () => {
  it("given a wide table > then the wrapper is a sideways scroller that can shrink", () => {
    expect(ADMIN_TABLE_SCROLL_CLASS).toContain("overflow-x-auto");
    expect(ADMIN_TABLE_SCROLL_CLASS).toContain("min-w-0");
    expect(ADMIN_TABLE_SCROLL_CLASS).toContain("overscroll-x-contain");
  });
});

describe("ADMIN_DOCK_CONTENT_PAD_CLASS", () => {
  it("given the phone dock > then the page leaves room above it until desktop", () => {
    expect(ADMIN_DOCK_CONTENT_PAD_CLASS).toContain("5.5rem");
    expect(ADMIN_DOCK_CONTENT_PAD_CLASS).toContain("lg:pb-6");
  });

  it("admin layout mounts the dock and uses the pad class", () => {
    const layout = readFileSync(
      resolve(process.cwd(), "src/app/(admin)/layout.tsx"),
      "utf8",
    );
    expect(layout).toContain("AdminDockNav");
    expect(layout).toContain("ADMIN_DOCK_CONTENT_PAD_CLASS");
  });

  it("admin layout does not use py-4, which would fight the dock bottom pad", () => {
    const layout = readFileSync(
      resolve(process.cwd(), "src/app/(admin)/layout.tsx"),
      "utf8",
    );
    expect(layout).not.toMatch(/\bpy-4\b/);
    expect(layout).toMatch(/\bpt-4\b/);
  });
});

describe("dock stacking", () => {
  it("sits above the dim overlay so More stays tappable, and below the side menu", () => {
    const dock = readFileSync(
      resolve(process.cwd(), "src/layout/AdminDockNav.tsx"),
      "utf8",
    );
    const backdrop = readFileSync(
      resolve(process.cwd(), "src/layout/Backdrop.tsx"),
      "utf8",
    );
    const sidebar = readFileSync(
      resolve(process.cwd(), "src/layout/AppSidebarContent.tsx"),
      "utf8",
    );
    expect(dock).toMatch(/\bz-40\b/);
    expect(dock).not.toMatch(/\bz-30\b/);
    expect(backdrop).toMatch(/\bz-40\b/);
    expect(sidebar).toMatch(/\bz-50\b/);
  });

  it("keeps the overlay and dimmer in the gap between header and dock", () => {
    expect(ADMIN_OVERLAY_GAP_CLASS).toContain(ADMIN_HEADER_BOTTOM_CSS_VAR);
    expect(ADMIN_OVERLAY_GAP_CLASS).toContain("7.5rem");
    expect(ADMIN_OVERLAY_GAP_CLASS).toContain("5.5rem");
    expect(ADMIN_OVERLAY_GAP_CLASS).not.toContain("top-16");
    const backdrop = readFileSync(
      resolve(process.cwd(), "src/layout/Backdrop.tsx"),
      "utf8",
    );
    const sidebar = readFileSync(
      resolve(process.cwd(), "src/layout/AppSidebarContent.tsx"),
      "utf8",
    );
    const layout = readFileSync(
      resolve(process.cwd(), "src/app/(admin)/layout.tsx"),
      "utf8",
    );
    expect(backdrop).toContain("ADMIN_OVERLAY_GAP_CLASS");
    expect(backdrop).not.toMatch(/\binset-0\b/);
    expect(sidebar).toContain("ADMIN_OVERLAY_GAP_CLASS");
    expect(sidebar).toMatch(/lg:h-screen/);
    expect(sidebar).toContain("overflow-hidden");
    expect(layout).not.toMatch(/relative z-10/);
    const header = readFileSync(
      resolve(process.cwd(), "src/layout/AppHeader.tsx"),
      "utf8",
    );
    expect(header).toContain("publishAdminHeaderBottom");
    const chart = readFileSync(
      resolve(process.cwd(), "src/components/ecommerce/StatisticsChart.tsx"),
      "utf8",
    );
    expect(chart).toContain("min-w-0 md:min-w-[640px]");
    expect(chart).not.toContain("min-w-[1000px]");
  });
});

describe("ADMIN_SUBNAV_SCROLL_CLASS", () => {
  it("given many section tabs > then the row swipes sideways instead of wrapping", () => {
    expect(ADMIN_SUBNAV_SCROLL_CLASS).toContain("flex-nowrap");
    expect(ADMIN_SUBNAV_SCROLL_CLASS).toContain("overflow-x-auto");
    expect(ADMIN_SUBNAV_TAB_CLASS).toContain("shrink-0");
  });
});

describe("publishAdminHeaderBottom", () => {
  it("given a header box > then it publishes the viewport bottom as a CSS variable", () => {
    const header = document.createElement("header");
    header.getBoundingClientRect = () =>
      ({
        bottom: 153.4,
        top: 32,
        height: 121.4,
        left: 0,
        right: 390,
        width: 390,
        x: 0,
        y: 32,
        toJSON() {
          return {};
        },
      }) as DOMRect;
    publishAdminHeaderBottom(header);
    expect(
      document.documentElement.style.getPropertyValue(
        ADMIN_HEADER_BOTTOM_CSS_VAR,
      ),
    ).toBe("154px");
    publishAdminHeaderBottom(null);
    expect(
      document.documentElement.style.getPropertyValue(
        ADMIN_HEADER_BOTTOM_CSS_VAR,
      ),
    ).toBe("");
  });
});

describe("scrollAdminSubnavTabIntoView", () => {
  function rect(left: number, width: number): DOMRect {
    return {
      left,
      right: left + width,
      width,
      top: 0,
      bottom: 40,
      height: 40,
      x: left,
      y: 0,
      toJSON: () => ({}),
    } as DOMRect;
  }

  function tabInRow() {
    const row = document.createElement("nav");
    row.style.overflowX = "auto";
    row.getBoundingClientRect = () => rect(0, 400);
    row.scrollLeft = 0;
    const tab = document.createElement("a");
    tab.getBoundingClientRect = () => rect(600, 100);
    const pageScrolls: unknown[] = [];
    tab.scrollIntoView = ((opts?: unknown) => {
      pageScrolls.push(opts);
    }) as typeof tab.scrollIntoView;
    row.appendChild(tab);
    document.body.appendChild(row);
    return { row, tab, pageScrolls };
  }

  it("given a tab off to the side of its row > then it centres the tab by sliding only the row", () => {
    const { row, tab } = tabInRow();
    scrollAdminSubnavTabIntoView(tab);
    // tab centre 650, row centre 200 → slide the row 450px
    expect(row.scrollLeft).toBe(450);
    row.remove();
  });

  it("given the page is scrolled down to a form > then centring the tab never moves the page", () => {
    const { row, tab, pageScrolls } = tabInRow();
    scrollAdminSubnavTabIntoView(tab);
    expect(pageScrolls).toEqual([]);
    row.remove();
  });

  it("given no element > then it does nothing", () => {
    expect(() => scrollAdminSubnavTabIntoView(null)).not.toThrow();
  });
});

describe("publishAdminSidebarRight", () => {
  it("given the expanded desktop sidebar > then publishes its right edge", () => {
    const aside = document.createElement("aside");
    aside.getBoundingClientRect = () =>
      ({
        bottom: 900,
        top: 0,
        height: 900,
        left: 0,
        right: 290,
        width: 290,
        x: 0,
        y: 0,
        toJSON() {
          return {};
        },
      }) as DOMRect;

    publishAdminSidebarRight(aside);
    expect(
      document.documentElement.style.getPropertyValue(
        ADMIN_SIDEBAR_RIGHT_CSS_VAR,
      ),
    ).toBe("290px");
  });

  it("given the off-canvas phone sidebar (legacy left) > then publishes zero, not a negative edge", () => {
    const aside = document.createElement("aside");
    aside.getBoundingClientRect = () =>
      ({
        bottom: 700,
        top: 120,
        height: 580,
        left: -290,
        right: 0,
        width: 290,
        x: -290,
        y: 120,
        toJSON() {
          return {};
        },
      }) as DOMRect;

    publishAdminSidebarRight(aside);
    expect(
      document.documentElement.style.getPropertyValue(
        ADMIN_SIDEBAR_RIGHT_CSS_VAR,
      ),
    ).toBe("0px");
  });

  it("given the off-canvas right More drawer > then publishes zero, not a past-viewport edge", () => {
    Object.defineProperty(window, "innerWidth", {
      configurable: true,
      writable: true,
      value: 390,
    });
    const aside = document.createElement("aside");
    aside.getBoundingClientRect = () =>
      ({
        bottom: 700,
        top: 120,
        height: 580,
        left: 390,
        right: 680,
        width: 290,
        x: 390,
        y: 120,
        toJSON() {
          return {};
        },
      }) as DOMRect;

    publishAdminSidebarRight(aside);
    expect(
      document.documentElement.style.getPropertyValue(
        ADMIN_SIDEBAR_RIGHT_CSS_VAR,
      ),
    ).toBe("0px");
  });

  it("given the sidebar unmounts > then the variable is cleared", () => {
    publishAdminSidebarRight(null);
    expect(
      document.documentElement.style.getPropertyValue(
        ADMIN_SIDEBAR_RIGHT_CSS_VAR,
      ),
    ).toBe("");
  });
});

describe("ADMIN_CONTENT_OVERLAY_CLASS", () => {
  // Owner, 2026-09-05: a full-screen editor hid the menu bar and the header, so the
  // operator lost every other way out of the page. An overlay that fills only
  // the content area keeps both on screen and usable.
  it("given the content overlay > then it starts under the live header", () => {
    expect(ADMIN_CONTENT_OVERLAY_CLASS).toContain(ADMIN_HEADER_BOTTOM_CSS_VAR);
  });

  it("given desktop > then it starts at the sidebar's right edge", () => {
    expect(ADMIN_CONTENT_OVERLAY_CLASS).toContain(
      `lg:left-[var(${ADMIN_SIDEBAR_RIGHT_CSS_VAR},0px)]`,
    );
    expect(ADMIN_CONTENT_OVERLAY_CLASS).toContain("left-0");
  });

  it("given a phone > then it stops above the dock and fills the width", () => {
    expect(ADMIN_CONTENT_OVERLAY_CLASS).toContain("5.5rem");
    expect(ADMIN_CONTENT_OVERLAY_CLASS).toContain("lg:bottom-0");
    expect(ADMIN_CONTENT_OVERLAY_CLASS).toContain("right-0");
  });

  it("given the overlay > then it is fixed, never inset-0", () => {
    expect(ADMIN_CONTENT_OVERLAY_CLASS).toContain("fixed");
    expect(ADMIN_CONTENT_OVERLAY_CLASS).not.toContain("inset-0");
  });

  // Tailwind generates a rule only for class names it can read as literal text
  // in a source file. Assembled by interpolation, the desktop left offset
  // produced no CSS at all and the overlay silently sat on top of the menu bar.
  // (Do not spell a class name out in a comment here either — the scanner reads
  // comments too, and an illustrative one becomes real, broken CSS.)
  it("given the source > then every class is written literally for the scanner", () => {
    const source = readFileSync(
      resolve(__dirname, "./adminResponsive.ts"),
      "utf8",
    );
    for (const className of ADMIN_CONTENT_OVERLAY_CLASS.split(" ")) {
      expect(source).toContain(className);
    }
  });
});
