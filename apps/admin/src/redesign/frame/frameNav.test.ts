import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { isNavSubItemVisible, navItems } from "@/layout/AppSidebarContent";
import type { Permission } from "@/lib/rbac";

import { FRAME_ICON_PATHS } from "./frameIcons";
import {
  FRAME_SECTIONS,
  dockSections,
  frameBreadcrumbCrumbs,
  frameBreadcrumbTrail,
  frameContentShell,
  frameSubPageCrumb,
  resolveFrameLocation,
  visibleFrameSections,
  type FrameNavSection,
} from "./frameNav";

afterEach(() => vi.unstubAllEnvs());

/** Every page today's sidebar can open: top-level links and every sub-item. */
function sidebarPaths(): string[] {
  return navItems.flatMap((item) => [
    ...(item.path ? [item.path] : []),
    ...(item.subItems ?? []).map((sub) => sub.path),
  ]);
}

/**
 * Every page the admin app has: each `page.tsx` under src/app, with route
 * groups such as `(admin)` dropped and dynamic segments left out.
 */
function appRoutes(dir = resolve(process.cwd(), "src/app"), at = ""): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.isFile()) return entry.name === "page.tsx" ? [at || "/"] : [];
    if (!entry.isDirectory() || entry.name.startsWith("[")) return [];
    const segment = /^\(.*\)$/.test(entry.name) ? "" : `/${entry.name}`;
    return appRoutes(join(dir, entry.name), `${at}${segment}`);
  });
}

/** Each app route with its page file, keyed as appRoutes() keys it. */
function appPageFiles(
  dir = resolve(process.cwd(), "src/app"),
  at = "",
): [string, string][] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(
    (entry): [string, string][] => {
      if (entry.isFile()) {
        return entry.name === "page.tsx"
          ? [[at || "/", join(dir, entry.name)]]
          : [];
      }
      if (!entry.isDirectory() || entry.name.startsWith("[")) return [];
      const segment = /^\(.*\)$/.test(entry.name) ? "" : `/${entry.name}`;
      return appPageFiles(join(dir, entry.name), `${at}${segment}`);
    },
  );
}

function framePaths(sections: readonly FrameNavSection[]): string[] {
  return sections.flatMap((section) =>
    section.groups.flatMap((group) => group.items.map((item) => item.path)),
  );
}

function labels(sections: readonly FrameNavSection[]): string[] {
  return sections.flatMap((section) =>
    section.groups.flatMap((group) => group.items.map((item) => item.label)),
  );
}

const allowAll = () => true;

describe("FRAME_SECTIONS > coverage", () => {
  it("every sidebar page appears in exactly one frame item", () => {
    const frame = framePaths(FRAME_SECTIONS);
    for (const path of sidebarPaths()) {
      expect(
        frame.filter((p) => p === path),
        `sidebar page ${path}`,
      ).toHaveLength(1);
    }
  });

  it("every frame item opens a page the app has (no invented routes)", () => {
    const routes = new Set(appRoutes());
    for (const path of framePaths(FRAME_SECTIONS)) {
      const pathname = path.split("?")[0];
      expect(routes.has(pathname), `frame item ${path}`).toBe(true);
    }
  });

  it("no two frame items open the same page", () => {
    const paths = framePaths(FRAME_SECTIONS);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("lists 86 pages: the 82 after #3133, Unclaimed (#3108), the Inbox and Money overviews and Deletion requests (founder, 10 Dec 2026)", () => {
    expect(labels(FRAME_SECTIONS)).toHaveLength(86);
  });

  it("no item opens a blank page but the two section overviews, Cash flow, Quest home and Quest tasks (piece-off stubs; #4354 / #4250; founder, 10 Dec 2026)", () => {
    const files = new Map(appPageFiles());
    const blank = framePaths(FRAME_SECTIONS).filter((path) => {
      const file = files.get(path.split("?")[0]);
      return file ? /\breturn null;/.test(readFileSync(file, "utf8")) : false;
    });
    expect(blank).toEqual([
      "/inbox",
      "/money",
      "/transactions/cash-flow",
      "/quest/home",
      "/quest/tasks",
    ]);
  });
});

describe("FRAME_SECTIONS > follows the tab 9 menu drawing (MenuBars.dc.html, 24 Oct 2026)", () => {
  it("lists the eleven rail sections in the drawing's order", () => {
    expect(FRAME_SECTIONS.map((s) => [s.key, s.label])).toEqual([
      ["home", "Home"],
      ["inbox", "Inbox"],
      ["money", "Money"],
      ["conversions", "Conversions"],
      ["members", "Members"],
      ["brands", "Brands"],
      ["partners", "Partners"],
      ["marketing", "Marketing"],
      ["quest", "Quest"],
      ["store", "Store"],
      ["settings", "Settings"],
    ]);
  });

  it("draws each rail section with the drawing's icon", () => {
    expect(FRAME_SECTIONS.map((s) => s.icon)).toEqual([
      "home",
      "inbox",
      "wallet",
      "refresh",
      "users",
      "store",
      "link",
      "megaphone",
      "trophy",
      "cart",
      "settings",
    ]);
  });

  it("groups and orders every section's pages as drawn", () => {
    const shape = FRAME_SECTIONS.map((s) => [
      s.key,
      s.groups.map((g) => [g.title ?? null, g.items.map((i) => i.label)]),
    ]);
    expect(shape).toEqual([
      [
        "home",
        [
          [
            null,
            ["Platform dashboard", "Executive overview", "Platform activity"],
          ],
        ],
      ],
      // Each section overview is its section's first line, in an untitled
      // group of its own where the section's groups have titles (founder,
      // 10 Dec 2026: "each big module ... should have their own dashboard and
      // make it as default").
      ["inbox", [[null, ["Inbox overview", "Customer inbox"]]]],
      [
        "money",
        [
          [null, ["Money overview"]],
          [
            "Money out",
            [
              "Withdraw requests",
              "Referral payouts",
              "Give rewards",
              "MyCashback contested",
            ],
          ],
          ["Records and fees", ["Cash flow", "Transactions", "Fee structure"]],
        ],
      ],
      [
        "conversions",
        [
          [
            "To check",
            [
              "Held conversions",
              "Unclaimed",
              "Missing conversions",
              "Untagged orders",
              "Rejection notes",
              "Test orders",
              "Shop orders watch",
            ],
          ],
          [
            "All conversions",
            [
              "Conversion lists",
              "Created conversions",
              "Refresh from partner",
              "Find linked records",
            ],
          ],
        ],
      ],
      [
        "members",
        [
          [
            "Accounts",
            [
              "GoGoCash users",
              "Deletion requests",
              "MyCashback users",
              "Credit score",
            ],
          ],
          ["Plans", ["Membership", "Subscription", "GoGoPass"]],
          ["Access", ["Product access"]],
        ],
      ],
      [
        "brands",
        [
          [
            "Brands",
            [
              "Brands",
              "Create brand",
              "Group links into a brand",
              "No-offer brands",
            ],
          ],
          [
            "Shop pages",
            ["Top brands", "Landing rails", "Category", "Discover", "Search"],
          ],
        ],
      ],
      [
        "partners",
        [
          [
            "Programs",
            [
              "Commission",
              "Program rules",
              "Terms by category",
              "Marketplace shops",
            ],
          ],
          [
            "Tracking",
            [
              "User tracking links",
              "Stuck tracking links",
              "Tracking liveness",
              "Bulk attach Impact links",
            ],
          ],
        ],
      ],
      [
        "marketing",
        [
          [
            "Referral",
            [
              "Referral program",
              "Referral offer",
              "Invite funnel",
              "Invite claims",
            ],
          ],
          [
            "Offers and messages",
            [
              "Coupons",
              "Withdraw fee coupons",
              "Campaigns and email",
              "Flash sale",
            ],
          ],
          [
            "Banners and pop-ups",
            [
              "Home page banner",
              "Page banners",
              "Modal pop-ups",
              "Pop-up status",
              "Floating widget",
            ],
          ],
        ],
      ],
      [
        "quest",
        [
          [
            "Quests",
            ["Quest home", "Quest list", "Create quest", "Quest tasks"],
          ],
          ["Results", ["Winners", "Rank prizes", "Give points"]],
          ["Partners", ["Sponsors"]],
        ],
      ],
      [
        "store",
        [
          [
            null,
            [
              "Store overview",
              "Store banners",
              "Shops",
              "Products",
              "Inventory",
              "Orders",
            ],
          ],
        ],
      ],
      [
        "settings",
        [
          [
            "Platform",
            [
              "Markets",
              "Sign-in options",
              "Legal",
              "Feature status",
              "Partner apps",
            ],
          ],
          ["Access", ["Admin users", "Roles"]],
          [
            "Alerts and help",
            ["Alert routing", "Transactional emails", "Admin guide"],
          ],
        ],
      ],
    ]);
  });

  it("opens the pages the drawing's map names, the hidden ones included", () => {
    const byLabel = new Map(
      FRAME_SECTIONS.flatMap((s) =>
        s.groups.flatMap((g) => g.items.map((i) => [i.label, i.path])),
      ),
    );
    expect(Object.fromEntries(byLabel)).toMatchObject({
      "Executive overview": "/executive",
      "Find linked records": "/ops-search",
      GoGoPass: "/gogopass",
      "Group links into a brand": "/brands/grouping",
      "No-offer brands": "/brands/parents",
      "Bulk attach Impact links": "/brands/bulk-attach-tracking",
      "Create quest": "/quest/create",
      "Alert routing": "/notifications?tab=ops",
      "Transactional emails": "/notifications?tab=catalog",
      "Admin guide": "/support",
      "Withdraw fee coupons": "/coupon/withdraw-fee",
      "Give rewards": "/reward",
      "Partner apps": "/partners",
      "Stuck tracking links": "/stuck-reservations",
    });
  });

  it("given Cash flow and Quest home > then they open their blank pages until their server is ready (owner, 25 Oct 2026)", () => {
    const byLabel = new Map(
      FRAME_SECTIONS.flatMap((s) =>
        s.groups.flatMap((g) => g.items.map((i) => [i.label, i.path])),
      ),
    );
    expect(Object.fromEntries(byLabel)).toMatchObject({
      "Cash flow": "/transactions/cash-flow",
      "Quest home": "/quest/home",
    });
  });

  it("given Quest tasks > then /quest/tasks (#4250); Winners and Rank prizes stay classic until 61–62 (#4354)", () => {
    const byLabel = new Map(
      FRAME_SECTIONS.flatMap((s) =>
        s.groups.flatMap((g) => g.items.map((i) => [i.label, i.path])),
      ),
    );
    expect(Object.fromEntries(byLabel)).toMatchObject({
      "Quest tasks": "/quest/tasks",
      Winners: "/quest?panel=winners",
      "Rank prizes": "/quest?panel=rewards",
    });
  });
});

describe("visibleFrameSections > Quest tasks follows its piece (#5128)", () => {
  const visiblePaths = () =>
    framePaths(visibleFrameSections(allowAll, "superadmin"));

  it("given quest-tasks off > then the line is hidden, so no blank page opens", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame");
    expect(visiblePaths()).not.toContain("/quest/tasks");
    expect(visiblePaths()).toContain("/quest/create");
  });

  it("given quest-tasks unset > then hidden too (fails closed)", () => {
    expect(visiblePaths()).not.toContain("/quest/tasks");
  });

  it("given quest-tasks on > then the line opens /quest/tasks", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-tasks");
    expect(visiblePaths()).toContain("/quest/tasks");
  });
});

describe("visibleFrameSections > Cash flow and Quest home follow their pieces", () => {
  const visiblePaths = () =>
    framePaths(visibleFrameSections(allowAll, "superadmin"));

  it("given the first production mix > then neither line shows, so no blank page opens", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,auth,errors,account");
    expect(visiblePaths()).not.toContain("/transactions/cash-flow");
    expect(visiblePaths()).not.toContain("/quest/home");
    expect(visiblePaths()).toContain("/transactions");
    expect(visiblePaths()).toContain("/quest");
  });

  it("given every piece on > then Cash flow stays hidden, because its route still renders nothing", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    expect(visiblePaths()).not.toContain("/transactions/cash-flow");
    expect(visiblePaths()).toContain("/quest/home");
  });

  it("given quest-home on > then the Quest home line shows", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-home");
    expect(visiblePaths()).toContain("/quest/home");
    expect(visiblePaths()).not.toContain("/transactions/cash-flow");
  });
});

describe("visibleFrameSections > the section overviews follow their piece (founder, 10 Dec 2026)", () => {
  const visibleLabels = (can: (p: Permission) => boolean = allowAll) =>
    labels(visibleFrameSections(can, "superadmin"));

  it("given the production mix > then neither overview shows, so no blank page opens", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    expect(visibleLabels()).not.toContain("Money overview");
    expect(visibleLabels()).not.toContain("Inbox overview");
    expect(visibleLabels()).toContain("Withdraw requests");
  });

  it("given section-overview unset > then hidden too (fails closed)", () => {
    expect(visibleLabels()).not.toContain("Money overview");
    expect(visibleLabels()).not.toContain("Inbox overview");
  });

  it("given section-overview on > then each overview is the first line of its section", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,section-overview");
    const sections = visibleFrameSections(allowAll, "superadmin");
    const first = (key: string) =>
      sections.find((s) => s.key === key)?.groups[0]?.items[0];
    expect(first("money")).toEqual({
      label: "Money overview",
      path: "/money",
      icon: "chart",
    });
    expect(first("inbox")).toEqual({
      label: "Inbox overview",
      path: "/inbox",
      icon: "chart",
    });
  });

  it("given section-overview on > then each overview needs the permission of the page whose numbers it shows", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,section-overview");
    expect(visibleLabels((p) => p !== "withdraw:view")).not.toContain(
      "Money overview",
    );
    expect(visibleLabels((p) => p !== "withdraw:view")).toContain(
      "Inbox overview",
    );
    expect(visibleLabels((p) => p !== "inbox:view")).not.toContain(
      "Inbox overview",
    );
    expect(visibleLabels((p) => p !== "inbox:view")).toContain(
      "Money overview",
    );
  });
});

describe("visibleFrameSections > Rank prizes follows its piece (#4252)", () => {
  const rankPrizesLine = () =>
    visibleFrameSections(allowAll, "superadmin")
      .flatMap((section) => section.groups.flatMap((group) => group.items))
      .find((item) => item.label === "Rank prizes");

  it("given rank-prizes on > then the line opens /quest/rank-prizes, the page it is current on", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rank-prizes");
    expect(rankPrizesLine()?.path).toBe("/quest/rank-prizes");
    const sections = visibleFrameSections(allowAll, "superadmin");
    expect(
      resolveFrameLocation(sections, "/quest/rank-prizes", "")?.item.label,
    ).toBe("Rank prizes");
  });

  it("given rank-prizes off > then the line still opens the classic editor's rewards panel", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-tasks");
    expect(rankPrizesLine()?.path).toBe("/quest?panel=rewards");
  });

  it("given the variable missing > then classic too (fails closed)", () => {
    expect(rankPrizesLine()?.path).toBe("/quest?panel=rewards");
  });

  it("given rank-prizes on and quest-winners off > then only Rank prizes moves; Winners stays classic", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rank-prizes");
    const lines = visibleFrameSections(allowAll, "superadmin").flatMap(
      (section) => section.groups.flatMap((group) => group.items),
    );
    expect(lines.find((item) => item.label === "Winners")?.path).toBe(
      "/quest?panel=winners",
    );
    expect(lines.find((item) => item.label === "Rank prizes")?.path).toBe(
      "/quest/rank-prizes",
    );
  });
});

describe("visibleFrameSections > Winners follows its piece (#4251)", () => {
  const winnersPath = () =>
    visibleFrameSections(allowAll, "superadmin")
      .flatMap((s) => s.groups.flatMap((g) => g.items))
      .find((item) => item.label === "Winners")?.path;

  it("given quest-winners on > then the line opens /quest/winners", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-winners");
    expect(winnersPath()).toBe("/quest/winners");
  });

  it("given quest-winners off > then the line still opens the classic /quest?panel=winners", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-tasks");
    expect(winnersPath()).toBe("/quest?panel=winners");
  });

  it("given quest-winners unset > then classic too (fails closed)", () => {
    expect(winnersPath()).toBe("/quest?panel=winners");
  });

  it("given quest-winners on > then /quest/winners is the current Winners line", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-winners");
    const location = resolveFrameLocation(
      visibleFrameSections(allowAll, "superadmin"),
      "/quest/winners",
      "",
    );
    expect(frameBreadcrumbTrail(location)).toEqual([
      "Quest",
      "Results",
      "Winners",
    ]);
  });
});

describe("FRAME_SECTIONS > Unclaimed (#3108)", () => {
  it("lists it under Conversions To check after Held conversions", () => {
    const toCheck = FRAME_SECTIONS.find((s) => s.key === "conversions")
      ?.groups.find((g) => g.title === "To check")
      ?.items.map((i) => [i.label, i.path]);
    expect(toCheck?.[0]).toEqual(["Held conversions", "/conversion/held"]);
    expect(toCheck?.[1]).toEqual(["Unclaimed", "/conversion/unclaimed"]);
  });

  it("opens the page Conversion Management already has", () => {
    const byLabel = new Map(
      FRAME_SECTIONS.flatMap((s) =>
        s.groups.flatMap((g) => g.items.map((i) => [i.label, i.path])),
      ),
    );
    expect(byLabel.get("Unclaimed")).toBe("/conversion/unclaimed");
  });
});

describe("FRAME_SECTIONS > Test orders and Shop orders watch (#3133)", () => {
  it("lists them under Conversions To check after Rejection notes", () => {
    const toCheck = FRAME_SECTIONS.find((s) => s.key === "conversions")
      ?.groups.find((g) => g.title === "To check")
      ?.items.map((i) => [i.label, i.path]);
    expect(toCheck).toEqual([
      ["Held conversions", "/conversion/held"],
      ["Unclaimed", "/conversion/unclaimed"],
      ["Missing conversions", "/missing-orders"],
      ["Untagged orders", "/conversion/untagged"],
      ["Rejection notes", "/conversion/rejection-notes"],
      ["Test orders", "/conversion/test-orders"],
      ["Shop orders watch", "/conversion/shop-orders-watch"],
    ]);
  });

  it("opens the pages Conversion Management already has", () => {
    const byLabel = new Map(
      FRAME_SECTIONS.flatMap((s) =>
        s.groups.flatMap((g) => g.items.map((i) => [i.label, i.path])),
      ),
    );
    expect(byLabel.get("Test orders")).toBe("/conversion/test-orders");
    expect(byLabel.get("Shop orders watch")).toBe(
      "/conversion/shop-orders-watch",
    );
  });
});

describe("resolveFrameLocation", () => {
  const where = (pathname: string, search = "") => {
    const hit = resolveFrameLocation(FRAME_SECTIONS, pathname, search);
    return hit ? [hit.section.key, hit.group.title, hit.item.label] : null;
  };

  it("given a tab query > then the item carrying that query wins", () => {
    expect(where("/brands", "tab=commission")).toEqual([
      "partners",
      "Programs",
      "Commission",
    ]);
    expect(where("/brands", "?tab=commission")).toEqual([
      "partners",
      "Programs",
      "Commission",
    ]);
    expect(where("/notifications", "tab=ops")?.[2]).toBe("Alert routing");
  });

  it("given extra params beside the tab > then the tab item still wins", () => {
    expect(where("/brands", "page=2&tab=policy")?.[2]).toBe(
      "Terms by category",
    );
  });

  it("given no query or an unknown tab > then the plain item wins", () => {
    expect(where("/brands")?.[2]).toBe("Brands");
    expect(where("/brands", "tab=nope")?.[2]).toBe("Brands");
    expect(where("/conversion", "tab=created")?.[2]).toBe(
      "Created conversions",
    );
    expect(where("/conversion")?.[2]).toBe("Conversion lists");
    expect(where("/conversion/test-orders")).toEqual([
      "conversions",
      "To check",
      "Test orders",
    ]);
    expect(where("/conversion/shop-orders-watch")).toEqual([
      "conversions",
      "To check",
      "Shop orders watch",
    ]);
    expect(where("/conversion/unclaimed")).toEqual([
      "conversions",
      "To check",
      "Unclaimed",
    ]);
    expect(where("/notifications", "tab=members")?.[2]).toBe(
      "Campaigns and email",
    );
  });

  it("given a detail page > then the longest segment prefix wins", () => {
    expect(where("/users/123")).toEqual([
      "members",
      "Accounts",
      "GoGoCash users",
    ]);
    expect(where("/users/mycashback/abc")?.[2]).toBe("MyCashback users");
    expect(where("/users/mycashback/contested")?.[2]).toBe(
      "MyCashback contested",
    );
    expect(where("/quest/abc/edit")?.[2]).toBe("Quest list");
    // Not under /brands/create-brand, and the tab items never act as prefixes.
    expect(where("/brands/652a3ed1d92d82000b8b5035")?.[2]).toBe("Brands");
  });

  it("given a path that only shares letters with an item > then nothing matches", () => {
    expect(where("/brandsx")).toBeNull();
    expect(where("/")).toBeNull();
    expect(where("/nowhere/at/all")).toBeNull();
  });

  it("given the quest list with a panel > then that quest item is current; a quest's own page stays under Quest list (#4354)", () => {
    expect(where("/quest")?.[2]).toBe("Quest list");
    expect(where("/quest/tasks")?.[2]).toBe("Quest tasks");
    expect(where("/quest", "panel=winners")?.[2]).toBe("Winners");
    expect(where("/quest", "panel=rewards")?.[2]).toBe("Rank prizes");
    expect(where("/quest/abc/edit", "panel=winners")?.[2]).toBe("Quest list");
  });
});

describe("frameBreadcrumbTrail", () => {
  it("given an untitled group > then section and page (Home › Platform dashboard)", () => {
    const location = resolveFrameLocation(FRAME_SECTIONS, "/dashboard", "");
    expect(frameBreadcrumbTrail(location)).toEqual([
      "Home",
      "Platform dashboard",
    ]);
  });

  it("given a group named like its section > then the name shows once (Brands › Create brand)", () => {
    const location = resolveFrameLocation(
      FRAME_SECTIONS,
      "/brands/create-brand",
      "",
    );
    expect(frameBreadcrumbTrail(location)).toEqual(["Brands", "Create brand"]);
  });

  it("given Money overview, alone in an untitled group above Money out > then section and page (Money › Money overview), never under Money out (founder, 10 Dec 2026)", () => {
    const location = resolveFrameLocation(FRAME_SECTIONS, "/money", "");
    expect(frameBreadcrumbTrail(location)).toEqual(["Money", "Money overview"]);
  });

  it("given a group with its own name > then section, group and page (Money › Money out › Withdraw requests)", () => {
    const location = resolveFrameLocation(FRAME_SECTIONS, "/withdraw", "");
    expect(frameBreadcrumbTrail(location)).toEqual([
      "Money",
      "Money out",
      "Withdraw requests",
    ]);
  });

  it("given Test orders or Shop orders watch > then Conversions › To check › the page (#3133)", () => {
    expect(
      frameBreadcrumbTrail(
        resolveFrameLocation(FRAME_SECTIONS, "/conversion/test-orders", ""),
      ),
    ).toEqual(["Conversions", "To check", "Test orders"]);
    expect(
      frameBreadcrumbTrail(
        resolveFrameLocation(
          FRAME_SECTIONS,
          "/conversion/shop-orders-watch",
          "",
        ),
      ),
    ).toEqual(["Conversions", "To check", "Shop orders watch"]);
  });

  it("given Unclaimed > then Conversions › To check › Unclaimed (#3108)", () => {
    expect(
      frameBreadcrumbTrail(
        resolveFrameLocation(FRAME_SECTIONS, "/conversion/unclaimed", ""),
      ),
    ).toEqual(["Conversions", "To check", "Unclaimed"]);
  });

  it("given no menu location > then no crumbs", () => {
    expect(frameBreadcrumbTrail(null)).toEqual([]);
  });
});

/**
 * The breadcrumb is a way back up the menu (founder, 10 Dec 2026: "this route
 * path should be clickable to redirect"). A section or group crumb opens the
 * first page of it the admin can open, as their menu lists it; the page's own
 * crumb opens the page.
 */
describe("frameBreadcrumbCrumbs > each crumb names the page it opens", () => {
  it("given Withdraw requests > then Money opens the section's first page: the Money overview while its piece is on, else Withdraw requests", () => {
    // The admin's own menu, as the frame builds it: the Money overview (#8910)
    // leads the section only while section-overview is on.
    const withdrawRequests = () =>
      frameBreadcrumbCrumbs(
        resolveFrameLocation(
          visibleFrameSections(allowAll, "superadmin"),
          "/withdraw",
          "",
        ),
      );
    expect(withdrawRequests()).toEqual([
      { label: "Money", href: "/withdraw" },
      { label: "Money out", href: "/withdraw" },
      { label: "Withdraw requests", href: "/withdraw" },
    ]);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,section-overview");
    expect(withdrawRequests()).toEqual([
      { label: "Money", href: "/money" },
      { label: "Money out", href: "/withdraw" },
      { label: "Withdraw requests", href: "/withdraw" },
    ]);
  });

  it("given Fee structure > then Records and fees opens its own first page the menu shows, not the hidden Cash flow", () => {
    const location = resolveFrameLocation(
      visibleFrameSections(allowAll, "superadmin"),
      "/fee",
      "",
    );
    expect(frameBreadcrumbCrumbs(location)).toEqual([
      { label: "Money", href: "/withdraw" },
      { label: "Records and fees", href: "/transactions" },
      { label: "Fee structure", href: "/fee" },
    ]);
  });

  it("given an admin who cannot open Withdraw requests > then Money opens the first Money page they can open", () => {
    const can = (permission: Permission) => permission !== "withdraw:view";
    const location = resolveFrameLocation(
      visibleFrameSections(can, "admin"),
      "/referral-payouts",
      "",
    );
    expect(frameBreadcrumbCrumbs(location)).toEqual([
      { label: "Money", href: "/referral-payouts" },
      { label: "Money out", href: "/referral-payouts" },
      { label: "Referral payouts", href: "/referral-payouts" },
    ]);
  });

  it("given Quest list, whose group repeats its section > then Quest opens the section's first page: Quest home while its piece is on, else the list", () => {
    const questList = () =>
      frameBreadcrumbCrumbs(
        resolveFrameLocation(
          visibleFrameSections(allowAll, "superadmin"),
          "/quest",
          "",
        ),
      );
    expect(questList()).toEqual([
      { label: "Quest", href: "/quest" },
      { label: "Quest list", href: "/quest" },
    ]);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,quest-home");
    expect(questList()).toEqual([
      { label: "Quest", href: "/quest/home" },
      { label: "Quest list", href: "/quest" },
    ]);
  });

  it("given no menu location > then no crumbs", () => {
    expect(frameBreadcrumbCrumbs(null)).toEqual([]);
  });
});

describe("visibleFrameSections > uses the sidebar's own gates", () => {
  it("given every permission and every piece on > then the whole menu shows except unbuilt Cash flow", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    // Every line, with Winners (#4251) and Rank prizes (#4252) on their
    // redesigned pages.
    const redesigned: Record<string, string> = {
      "/quest?panel=winners": "/quest/winners",
      "/quest?panel=rewards": "/quest/rank-prizes",
    };
    expect(framePaths(visibleFrameSections(allowAll, "superadmin"))).toEqual(
      framePaths(FRAME_SECTIONS)
        .filter((path) => path !== "/transactions/cash-flow")
        .map((path) => redesigned[path] ?? path),
    );
  });

  it("given an item's permission is missing > then only that item goes", () => {
    const sections = visibleFrameSections(
      (p: Permission) => p !== "withdraw:view",
      "superadmin",
    );
    const moneyOut = sections
      .find((s) => s.key === "money")
      ?.groups.find((g) => g.title === "Money out");
    expect(moneyOut?.items.map((i) => i.path)).not.toContain("/withdraw");
    expect(moneyOut?.items.map((i) => i.path)).toContain("/referral-payouts");
  });

  it("given a section's only page is not allowed > then the section goes", () => {
    const sections = visibleFrameSections(
      (p: Permission) => p !== "inbox:view",
      "superadmin",
    );
    expect(sections.map((s) => s.key)).not.toContain("inbox");
  });

  it("given no permissions at all > then only the ungated pages are left", () => {
    const sections = visibleFrameSections(() => false, "viewer");
    expect(sections.map((s) => s.key)).toEqual(["settings"]);
    expect(framePaths(sections)).toEqual(["/feature-status", "/support"]);
  });

  it("given a role floor item > then it follows meetsApiRoleFloor", () => {
    const contested = "/users/mycashback/contested";
    const usersOnly = (p: Permission) => p === "users:view";
    // Built-in tiers pass on rank alone.
    expect(framePaths(visibleFrameSections(usersOnly, "admin"))).toContain(
      contested,
    );
    expect(framePaths(visibleFrameSections(usersOnly, "viewer"))).not.toContain(
      contested,
    );
    // A custom role needs the item's permission.
    expect(
      framePaths(visibleFrameSections(usersOnly, "ops-lead")),
    ).not.toContain(contested);
    expect(
      framePaths(
        visibleFrameSections(
          (p) => p === "users:view" || p === "withdraw:approve",
          "ops-lead",
        ),
      ),
    ).toContain(contested);
  });

  it("given a page the sidebar does not list > then the route guard's own permission decides", () => {
    const withoutSuperadmin = framePaths(
      visibleFrameSections(
        (p: Permission) => p !== "adminUsers:manage",
        "admin",
      ),
    );
    expect(withoutSuperadmin).not.toContain("/executive");
    expect(withoutSuperadmin).toContain("/ops-search");

    const withoutConversions = framePaths(
      visibleFrameSections(
        (p: Permission) => p !== "conversion:view",
        "superadmin",
      ),
    );
    expect(withoutConversions).not.toContain("/ops-search");
    expect(withoutConversions).not.toContain("/conversion/test-orders");
    expect(withoutConversions).not.toContain("/conversion/shop-orders-watch");
    expect(withoutConversions).not.toContain("/conversion/unclaimed");
    expect(withoutConversions).toContain("/support");
  });

  it("given a pre-launch flag is 0 > then its pages go, then their group", () => {
    vi.stubEnv("NEXT_PUBLIC_ENABLE_GOGOPASS", "0");
    const members = () =>
      visibleFrameSections(allowAll, "superadmin").find(
        (s) => s.key === "members",
      );
    expect(members()?.groups.map((g) => g.title)).toEqual([
      "Accounts",
      "Access",
    ]);

    vi.stubEnv("NEXT_PUBLIC_ENABLE_CREDIT_SCORE", "0");
    expect(
      members()
        ?.groups.find((g) => g.title === "Accounts")
        ?.items.map((i) => i.path),
    ).toEqual(["/users", "/users/deletion-requests", "/users/mycashback"]);
  });
});

describe("frameSubPageCrumb > a sub-page's own crumb after its page", () => {
  it("given Withdraw's pending or transferred view > then Pending or Transferred", () => {
    expect(frameSubPageCrumb("/withdraw", "view=pending&tab=review")).toBe(
      "Pending",
    );
    expect(frameSubPageCrumb("/withdraw", "view=transferred&tab=all")).toBe(
      "Transferred",
    );
  });

  it("given the overview or another page > then none", () => {
    expect(frameSubPageCrumb("/withdraw", "")).toBeNull();
    expect(frameSubPageCrumb("/dashboard", "view=pending")).toBeNull();
  });
});

describe("frameContentShell > the page area each board draws", () => {
  it("given the Withdraw page > then the board's 24px above and 40px under, with no width cap", () => {
    const area = frameContentShell("/withdraw").split(/\s+/);
    expect(area).toEqual(expect.arrayContaining(["pt-6", "pb-10"]));
    expect(area.some((name) => name.startsWith("max-w-"))).toBe(false);
  });

  it("given a member page > then the MemberC board's full width, 20px above and 48px under", () => {
    const area = frameContentShell("/withdraw/66f1c2a9e4b07d3a1c5e8f20").split(
      /\s+/,
    );
    expect(area).toEqual(expect.arrayContaining(["pt-5", "pb-12"]));
    expect(area.some((name) => name.startsWith("max-w-"))).toBe(false);
  });

  it("given a main panel about 1440px wide or more > then an open docked side panel keeps its 440px clear of the page, 24px gap included (#5707 review round 1, L1)", () => {
    for (const path of [
      "/withdraw",
      "/dashboard",
      "/withdraw/66f1c2a9e4b07d3a1c5e8f20",
    ]) {
      expect(frameContentShell(path).split(/\s+/)).toContain(
        "min-[1760px]:group-has-[[data-panel-layer]_[data-detail-panel]]/panel-layer:pr-[464px]",
      );
    }
    // The selector inside is the one DetailPanelDock.test runs against an
    // open, a closed and an undocked panel: "[data-panel-layer] [data-detail-panel]".
  });

  it("given any other page > then the dashboard board's 24px above and 48px under, with no width cap (the page container sets the width, #5707)", () => {
    for (const path of ["/dashboard", "/profile", "/withdrawals-old"]) {
      const area = frameContentShell(path).split(/\s+/);
      expect(area).toEqual(expect.arrayContaining(["pt-6", "pb-12"]));
      expect(area.some((name) => name.startsWith("max-w-"))).toBe(false);
    }
  });

  it("given each area > then it publishes the room under it at the page's end: its own bottom padding plus the frame card's 8px margin and 1px border, which a DataTable keeps clear (#5707 review round 2, M1)", () => {
    for (const path of [
      "/withdraw",
      "/withdraw/66f1c2a9e4b07d3a1c5e8f20",
      "/dashboard",
      "/conversion",
    ]) {
      const area = frameContentShell(path).split(/\s+/);
      const pad = area.find((name) => /^pb-\d+$/.test(name));
      expect(pad, path).toBeDefined();
      const rem = Number(pad?.slice(3)) / 4;
      expect(area, path).toContain(
        `[--admin-content-foot:calc(${rem}rem+0.5rem+1px)]`,
      );
    }
    // The 0.5rem and 1px are the frame card's own margin and border.
    const frame = readFileSync(
      resolve(process.cwd(), "src/redesign/frame/AdminFrame.tsx"),
      "utf8",
    );
    const main = /<main[\s\S]*?className="([^"]*)"/.exec(frame)?.[1] ?? "";
    expect(main.split(/\s+/)).toEqual(
      expect.arrayContaining(["m-2", "border"]),
    );
  });
});

describe("dockSections > the phone dock's four sections and More (#5707)", () => {
  const keys = (sections: readonly FrameNavSection[]) =>
    sections.map((s) => s.key);
  const only = (wanted: readonly string[]) =>
    FRAME_SECTIONS.filter((s) => wanted.includes(s.key));

  it("given the whole menu > then the classic phone dock's four (Home, Money, Members, Brands) in rail order, and every other section under More in rail order", () => {
    const { primary, more } = dockSections(FRAME_SECTIONS);
    expect(keys(primary)).toEqual(["home", "money", "members", "brands"]);
    expect(keys(more)).toEqual([
      "inbox",
      "conversions",
      "partners",
      "marketing",
      "quest",
      "store",
      "settings",
    ]);
  });

  it("given an admin who cannot open Money or Members > then the next sections in rail order take their slots", () => {
    const { primary, more } = dockSections(
      FRAME_SECTIONS.filter((s) => s.key !== "money" && s.key !== "members"),
    );
    expect(keys(primary)).toEqual(["home", "inbox", "conversions", "brands"]);
    expect(keys(more)).toEqual([
      "partners",
      "marketing",
      "quest",
      "store",
      "settings",
    ]);
  });

  it("given five sections > then all five sit on the dock and there is no More, which would hold one", () => {
    const five = only(["home", "inbox", "money", "brands", "settings"]);
    expect(dockSections(five)).toEqual({ primary: five, more: [] });
  });

  it("given six sections > then four on the dock and two under More", () => {
    const six = only(["home", "inbox", "money", "brands", "quest", "settings"]);
    const { primary, more } = dockSections(six);
    expect(keys(primary)).toEqual(["home", "inbox", "money", "brands"]);
    expect(keys(more)).toEqual(["quest", "settings"]);
  });

  it("given no sections > then an empty dock", () => {
    expect(dockSections([])).toEqual({ primary: [], more: [] });
  });
});

describe("isNavSubItemVisible (shared with the sidebar)", () => {
  it("given requireSuperadmin > then only the superadmin sees it", () => {
    const sub = { name: "X", path: "/x", requireSuperadmin: true };
    expect(isNavSubItemVisible(sub, allowAll, "admin")).toBe(false);
    expect(isNavSubItemVisible(sub, allowAll, "superadmin")).toBe(true);
  });

  it("given a plain permission > then it follows can()", () => {
    const sub = { name: "X", path: "/x", permission: "fee:view" as const };
    expect(isNavSubItemVisible(sub, () => false, "superadmin")).toBe(false);
    expect(isNavSubItemVisible(sub, allowAll, null)).toBe(true);
  });
});

describe("menu icons (#5739 I2, founder decisions of 7 Nov 2026)", () => {
  const iconOf = (label: string) =>
    FRAME_SECTIONS.flatMap((s) => s.groups.flatMap((g) => g.items)).find(
      (item) => item.label === label,
    )?.icon;

  it("given the Fee structure line > then it draws the receipt, as its page header does", () => {
    expect(iconOf("Fee structure")).toBe("receipt");
  });

  it("given the Platform dashboard line > then it draws the chart, as its page header does", () => {
    expect(iconOf("Platform dashboard")).toBe("chart");
  });

  it.each([
    // Owner's icon picks of 13 Nov 2026: lines that shared a picture got
    // their own, and the rest keep their name.
    ["Customer inbox", "chat"],
    ["Campaigns and email", "email"],
    ["Transactional emails", "email"],
    ["Invite claims", "tray"],
    ["Cash flow", "cashFlow"],
    ["Flash sale", "flashSale"],
    ["Tracking liveness", "trackingLiveness"],
    ["Platform activity", "pulse"],
    ["Untagged orders", "untagged"],
    ["Referral offer", "referral"],
    ["GoGoPass", "gogopass"],
    ["Sign-in options", "signIn"],
    ["Top brands", "star"],
    ["Floating widget", "star"],
    ["Membership", "membership"],
    ["Winners", "crown"],
    ["Landing rails", "layers"],
    ["Bulk attach Impact links", "layers"],
    ["Modal pop-ups", "popups"],
    ["Inventory", "inventory"],
    ["Brands", "store"],
    ["Shops", "shop"],
    ["Marketplace shops", "shop"],
    ["Products", "box"],
    ["Discover", "globe"],
    ["Markets", "globe"],
    ["Alert routing", "bellAlert"],
  ])("given the %s line > then it draws %s", (label, icon) => {
    expect(iconOf(label)).toBe(icon);
  });

  it("given the icon set > then no Cashback rate icon exists until a board draws one", () => {
    expect(Object.keys(FRAME_ICON_PATHS)).not.toContain("percent");
    expect(Object.keys(FRAME_ICON_PATHS)).not.toContain("badgePercent");
  });
});
