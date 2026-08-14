import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/*
 * Founder call 2026-08-14: the claim rows reuse the wallet's status tag rather than
 * carrying a look-alike of it.
 *
 * The wallet's pill was inline styles plus two local helpers inside its screen, so the
 * claim rows could only copy it. It is now one component both render — the same extraction
 * ContactSupportSection and CustomerSectionTabs already went through.
 *
 * The reuse also fixes a real defect: every claim status rendered the SAME green, so an
 * Approved claim and a Rejected one were indistinguishable at a glance.
 */
const testDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(testDir, "../..");
const read = (relativePath: string) =>
  fs.readFileSync(path.join(mobileRoot, relativePath), "utf8");

const PILL = "src/components/StatusPill.tsx";
const WALLET = "src/screens/CustomerWalletScreen.tsx";
const MISSING_ORDERS = "src/screens/CustomerMissingOrdersScreen.tsx";

describe("StatusPill — one status tag for wallet rows and claim rows", () => {
  it("both screens render the shared pill", () => {
    expect(read(WALLET)).toContain("<StatusPill");
    expect(read(MISSING_ORDERS)).toContain("<StatusPill");
  });

  it("neither screen keeps its own copy of it", () => {
    // The wallet's inline pill and its two tone helpers moved into the component.
    const wallet = read(WALLET);
    expect(wallet).not.toContain("walletStatusPillStyle");
    expect(wallet).not.toContain("txStatusPillSuccess");
    // The claim card's private badge is gone with it.
    expect(read(MISSING_ORDERS)).not.toContain("claimStatusBadge");
  });

  it("carries the wallet's three tones, each with its own fill and text colour", () => {
    const pill = read(PILL);

    for (const tone of ["success", "pending", "failed", "info"]) {
      // Each tone owns BOTH halves — a fill without its text colour is how a tag ends up
      // unreadable on its own background.
      expect(pill, `${tone} fill`).toContain(`${tone}Pill: {`);
      expect(pill, `${tone} text`).toContain(`${tone}Text:`);
    }
    // Per-theme, because one green cannot serve a near-white and a dark surface.
    expect(pill).toContain("pickThemed");
  });

  it("claim statuses map by meaning, so approved and rejected cannot look alike", () => {
    const screen = read(MISSING_ORDERS);
    const map = screen.slice(screen.indexOf("MISSING_ORDER_STATUS_TONE"));

    expect(map).toMatch(/approved:\s*"success"/);
    expect(map).toMatch(/rejected:\s*"failed"/);
    expect(map).toMatch(/pending:\s*"pending"/);
    // Blue, not amber (founder call 2026-08-14): "under review" is with the team, which
    // is a different state from "pending", waiting to be picked up.
    expect(map).toMatch(/under_review:\s*"info"/);
  });

  it("every claim status has a tone — a new one cannot fall through to a default", () => {
    // Typed as a total Record over the claim status union, so adding a status to the
    // resource fails the typecheck here rather than rendering an unstyled tag.
    expect(read(MISSING_ORDERS)).toMatch(
      /MISSING_ORDER_STATUS_TONE:\s*Record<\s*CustomerMissingOrderClaim\["status"\]/,
    );
  });
});
