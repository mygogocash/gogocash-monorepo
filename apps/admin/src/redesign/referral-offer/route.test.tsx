import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ReferralProgrammePage from "@/app/(admin)/(others-pages)/referral-programme/page";
import ReferralProgrammeForm from "@/components/referral/ReferralProgrammeForm";

import ReferralOfferPage from "./ReferralOfferPage";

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

describe("/referral-programme: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=referral-offer > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,referral-offer");
    const page = await ReferralProgrammePage(props);
    expect(findElement(page, ReferralOfferPage)).not.toBeNull();
    expect(findElement(page, ReferralProgrammeForm)).toBeNull();
  });

  it("given the piece off > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,referral-program");
    const page = await ReferralProgrammePage(props);
    expect(findElement(page, ReferralOfferPage)).toBeNull();
    expect(findElement(page, ReferralProgrammeForm)).not.toBeNull();
  });

  it("given the flag unset > then the classic page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await ReferralProgrammePage(props);
    expect(findElement(page, ReferralOfferPage)).toBeNull();
    expect(findElement(page, ReferralProgrammeForm)).not.toBeNull();
  });
});
