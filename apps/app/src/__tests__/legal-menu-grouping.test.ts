import { describe, expect, it } from "vitest";

import {
  groupLegalProfileMenuItems,
  LEGAL_GROUP_HREF,
  LEGAL_GROUP_LABEL,
} from "@mobile/legal/legalNavigation";

/**
 * #1344 — the four legal rows were peers in the profile menu, which made a short
 * menu read as a wall of near-identical entries. They now sit behind one parent.
 *
 * The load-bearing property is that membership is decided by ROUTE SHAPE, not by
 * a list of labels: `mergeLegalProfileMenuItems` appends every published legal
 * document marked `navigation.profile`, so a label allow-list would let the next
 * published document escape the group and reappear as a loose top-level row.
 */
const NON_LEGAL = [
  { activePrefix: "/profile", href: "/profile", label: "Profile" },
  { activePrefix: "/wallet", href: "/wallet", label: "My Wallet" },
];
const EXTERNAL = [
  { external: true as const, href: "https://lin.ee/x", label: "Help Center" },
];

describe("legal profile menu grouping (#1344)", () => {
  it("collapses every legal row into one parent and keeps the rest in order", () => {
    const { children, items } = groupLegalProfileMenuItems([
      ...NON_LEGAL,
      { activePrefix: "/privacy-center", href: "/privacy-center", label: "Consent Preferences" },
      { activePrefix: "/legal", href: "/legal", label: "Legal documents" },
      { activePrefix: "/privacy-notice", href: "/privacy-notice", label: "Privacy Notice" },
      { activePrefix: "/terms-of-service", href: "/terms-of-service", label: "Terms of Service" },
      ...EXTERNAL,
    ]);

    expect(children.map((child) => child.href)).toEqual([
      "/privacy-center",
      "/legal",
      "/privacy-notice",
      "/terms-of-service",
    ]);
    expect(items.map((item) => item.label)).toEqual([
      "Profile",
      "My Wallet",
      LEGAL_GROUP_LABEL,
      "Help Center",
    ]);
  });

  it("places the parent where the first legal row was, not at the end", () => {
    const { items } = groupLegalProfileMenuItems([
      { href: "/profile", label: "Profile" },
      { href: "/privacy-notice", label: "Privacy Notice" },
      { href: "/wallet", label: "My Wallet" },
    ]);

    expect(items.map((item) => item.href)).toEqual([
      "/profile",
      LEGAL_GROUP_HREF,
      "/wallet",
    ]);
  });

  // The regression this guards: legal publishes a new document, it lands in the
  // menu via mergeLegalProfileMenuItems, and a label-matching grouper misses it.
  it("captures newly published /legal/<slug> documents without knowing their labels", () => {
    const { children, items } = groupLegalProfileMenuItems([
      ...NON_LEGAL,
      { href: "/legal/cookie-policy", label: "Cookie Policy" },
      { href: "/legal/anything-legal-publishes-next", label: "Brand New Doc" },
    ]);

    expect(children).toHaveLength(2);
    expect(items.filter((item) => item.href.startsWith("/legal/"))).toEqual([]);
    expect(items.map((item) => item.href)).toContain(LEGAL_GROUP_HREF);
  });

  it("marks the parent active for every child route, not just its own", () => {
    const { items } = groupLegalProfileMenuItems([
      { href: "/privacy-center", label: "Consent Preferences" },
      { href: "/terms-of-service", label: "Terms of Service" },
    ]);
    const parent = items.find((item) => item.href === LEGAL_GROUP_HREF);

    expect(parent?.activePrefixes).toEqual([
      LEGAL_GROUP_HREF,
      "/privacy-center",
      "/terms-of-service",
    ]);
  });

  it("never groups external links, and is a no-op when there is nothing legal", () => {
    const input = [...NON_LEGAL, ...EXTERNAL];
    const { children, items } = groupLegalProfileMenuItems(input);

    expect(children).toEqual([]);
    expect(items.map((item) => item.href)).toEqual(input.map((item) => item.href));
    expect(items.map((item) => item.href)).not.toContain(LEGAL_GROUP_HREF);
  });
});
