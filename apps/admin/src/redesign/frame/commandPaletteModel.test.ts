/**
 * The command palette's rules (#5796, slice 1): which pages it lists, how
 * typing narrows them, and which keys open it. The pages are the menu's own,
 * by the same rule (`visibleFrameSections`), so a role is never offered a page
 * the menu hides from it.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Permission } from "@/lib/rbac";

import {
  isPaletteShortcut,
  matchPalettePages,
  palettePages,
  type PaletteKey,
} from "./commandPaletteModel";
import { visibleFrameSections, type FrameNavSection } from "./frameNav";

afterEach(() => vi.unstubAllEnvs());

const allowAll = () => true;

function menuLabels(sections: readonly FrameNavSection[]): string[] {
  return sections.flatMap((section) =>
    section.groups.flatMap((group) => group.items.map((item) => item.label)),
  );
}

describe("palettePages > the menu's pages, by the menu's rule", () => {
  it("given a Super Admin > then every page the menu offers, in menu order, each with its place in the menu", () => {
    const sections = visibleFrameSections(allowAll, "superadmin");
    const pages = palettePages(sections);
    expect(pages.map((page) => page.label)).toEqual(menuLabels(sections));
    expect(pages[0]).toEqual({
      label: "Platform dashboard",
      path: "/dashboard",
      icon: "chart",
      place: ["Home"],
    });
    expect(pages.find((page) => page.path === "/withdraw")?.place).toEqual([
      "Money",
      "Money out",
    ]);
    // A group named like its section adds no second crumb, as the breadcrumb.
    expect(pages.find((page) => page.path === "/brands")?.place).toEqual([
      "Brands",
    ]);
  });

  it("given a role that opens two pages > then only those two, never a page the menu hides from it", () => {
    const can = (p: Permission) =>
      p === "withdraw:view" || p === "dashboard:view";
    const sections = visibleFrameSections(can, "viewer");
    const pages = palettePages(sections);
    expect(pages.map((page) => page.label)).toEqual(menuLabels(sections));
    expect(pages.map((page) => page.path)).toContain("/withdraw");
    expect(pages.map((page) => page.path)).not.toContain("/admin-users");
    expect(pages.map((page) => page.path)).not.toContain("/ops-search");
  });

  it("given no section > then no page", () => {
    expect(palettePages([])).toEqual([]);
  });
});

describe("matchPalettePages > typing narrows the list", () => {
  const pages = palettePages(visibleFrameSections(allowAll, "superadmin"));
  const labelsFor = (query: string) =>
    matchPalettePages(pages, query).map((page) => page.label);

  it("given nothing typed, or only spaces > then every page, in menu order", () => {
    expect(labelsFor("")).toEqual(pages.map((page) => page.label));
    expect(labelsFor("   ")).toEqual(pages.map((page) => page.label));
  });

  it("given part of a page's name, in any case > then that page", () => {
    expect(labelsFor("WITHDRAW")).toContain("Withdraw requests");
    expect(labelsFor("withdr")).toContain("Withdraw requests");
    expect(labelsFor("withdr")).not.toContain("Transactions");
  });

  it("given several words > then only pages that hold every word, in any order", () => {
    expect(labelsFor("payouts referral")).toEqual(["Referral payouts"]);
  });

  it("given a section's name > then that section's pages too, after the pages whose own name holds it", () => {
    const found = labelsFor("money");
    // No page is named "money", so the Money section's pages are listed.
    expect(found).toEqual(
      expect.arrayContaining([
        "Withdraw requests",
        "Transactions",
        "Fee structure",
      ]),
    );
    const brands = labelsFor("brand");
    // Brands itself (its own name starts with the words) comes first.
    expect(brands[0]).toBe("Brands");
    const ownName = brands.findIndex((label) => !/brand/i.test(label));
    if (ownName !== -1) {
      expect(
        brands.slice(ownName).every((label) => !/brand/i.test(label)),
      ).toBe(true);
    }
  });

  it("given a name that starts with the words > then it comes before a name that only holds them", () => {
    const found = labelsFor("coupons");
    const starts = found.filter((label) => /^coupons/i.test(label));
    const holds = found.filter((label) => !/^coupons/i.test(label));
    expect(found).toEqual([...starts, ...holds]);
  });

  it("given words whose best page sits after weaker ones in the menu > then the best comes first: the name that starts with them, then a name that holds them, then pages found by their group", () => {
    // Menu order is Transactions, Fee structure (Money › Records and fees),
    // then Withdraw fee coupons (Marketing). Cash flow is hidden while its
    // piece is off.
    expect(labelsFor("fee")).toEqual([
      "Fee structure",
      "Withdraw fee coupons",
      "Transactions",
    ]);
  });

  it.each([
    ["an ObjectId", "665f1c2e9b1d4a0012345678"],
    ["an email", "somchai@example.com"],
    ["a phone number", "+66812345678"],
    ["an order number", "ORD-123456"],
    ["an order number with a space", "ORD 123456"],
  ])(
    "given %s > then no page matches, so Enter goes to Find linked records as it did before the palette",
    (_, query) => {
      expect(labelsFor(query)).toEqual([]);
    },
  );

  it("given nothing that matches > then no page", () => {
    expect(labelsFor("zzzz")).toEqual([]);
  });
});

describe("isPaletteShortcut > Cmd+K and Ctrl+K", () => {
  const key = (over: Partial<PaletteKey>): PaletteKey => ({
    key: "k",
    code: "KeyK",
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...over,
  });

  it("given Cmd+K or Ctrl+K > then it opens the palette", () => {
    expect(isPaletteShortcut(key({ metaKey: true }))).toBe(true);
    expect(isPaletteShortcut(key({ ctrlKey: true }))).toBe(true);
    // Caps Lock on.
    expect(isPaletteShortcut(key({ metaKey: true, key: "K" }))).toBe(true);
  });

  it("given a Thai or other non-Latin keyboard layout > then the K key still opens it", () => {
    expect(
      isPaletteShortcut(key({ ctrlKey: true, key: "า", code: "KeyK" })),
    ).toBe(true);
  });

  it("given K alone, Shift or Alt with it, or another key > then it does not", () => {
    expect(isPaletteShortcut(key({}))).toBe(false);
    expect(
      isPaletteShortcut(key({ metaKey: true, shiftKey: true, key: "K" })),
    ).toBe(false);
    expect(
      isPaletteShortcut(key({ metaKey: true, altKey: true, key: "˚" })),
    ).toBe(false);
    expect(
      isPaletteShortcut(key({ metaKey: true, key: "j", code: "KeyJ" })),
    ).toBe(false);
  });

  it("given a layout that moves K (Dvorak's K sits on the V key) > then the key that types k opens it, and the key that types another Latin letter does not", () => {
    expect(
      isPaletteShortcut(key({ metaKey: true, key: "k", code: "KeyV" })),
    ).toBe(true);
    expect(
      isPaletteShortcut(key({ metaKey: true, key: "t", code: "KeyK" })),
    ).toBe(false);
  });
});
