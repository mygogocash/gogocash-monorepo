import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ClassicReferralPayoutsPage from "@/app/(admin)/(others-pages)/referral-payouts/page";
import ConversionSubNav from "@/components/conversion/ConversionSubNav";
import ReferralPayoutsLedger from "@/components/referral/ReferralPayoutsLedger";

import ReferralPayoutsPage from "./ReferralPayoutsPage";

// Walks a server page's element tree through `children` (arrays too).
function findElement(node: ReactNode, type: unknown): ReactElement | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, type);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement(node)) return null;
  if (node.type === type) return node;
  const p = node.props as { children?: ReactNode };
  return findElement(p.children, type);
}

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/referral-payouts: the design-mix switch (#4196)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-payouts > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,referral-payouts");
    const page = await ClassicReferralPayoutsPage(props);
    expect(isValidElement(page) && page.type).toBe(ReferralPayoutsPage);
  });

  it("given the piece unset > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await ClassicReferralPayoutsPage(props);
    expect(isValidElement(page) && page.type).not.toBe(ReferralPayoutsPage);
    expect(findElement(page, ConversionSubNav)).not.toBeNull();
    expect(findElement(page, ReferralPayoutsLedger)).not.toBeNull();
  });

  it("given other pieces only > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,referral-program");
    const page = await ClassicReferralPayoutsPage(props);
    expect(isValidElement(page) && page.type).not.toBe(ReferralPayoutsPage);
    expect(findElement(page, ReferralPayoutsLedger)).not.toBeNull();
  });

  it("given none with the piece > then the classic page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "none,referral-payouts");
    const page = await ClassicReferralPayoutsPage(props);
    expect(isValidElement(page) && page.type).not.toBe(ReferralPayoutsPage);
    expect(findElement(page, ReferralPayoutsLedger)).not.toBeNull();
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await ClassicReferralPayoutsPage(props);
    expect(isValidElement(page) && page.type).toBe(ReferralPayoutsPage);
  });
});
