import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PendingOfferReviewPage, {
  generateStaticParams,
} from "@/app/(admin)/(others-pages)/brands/pending/[id]/page";
import PendingOfferReviewRouteClient from "@/components/offer/PendingOfferReviewRouteClient";

import PendingReviewPage from "./PendingReviewPage";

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
  params: Promise.resolve({ id: "o1" }),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

/** #3513 board 2C: its own `create-brand` piece (#5485). */
describe("/brands/pending/[id]: the create-brand switch", () => {
  it.each(["frame,brands", "", "none"])(
    "given %j > then the classic review, unchanged",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await PendingOfferReviewPage(props);
      const classic = findElement(page, PendingOfferReviewRouteClient);
      expect(classic).not.toBeNull();
      expect((classic!.props as { offerId: string }).offerId).toBe("o1");
      expect(findElement(page, PendingReviewPage)).toBeNull();
    },
  );

  it.each(["frame,create-brand", "all"])(
    "given %j > then the redesigned 2C page with the route's id",
    async (mix) => {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await PendingOfferReviewPage(props);
      const redesign = findElement(page, PendingReviewPage);
      expect(redesign).not.toBeNull();
      expect((redesign!.props as { offerId: string }).offerId).toBe("o1");
    },
  );

  it("keeps its static export params", () => {
    vi.stubEnv("BUILD_FOR_FIREBASE", "1");
    expect(generateStaticParams().length).toBeGreaterThan(0);
  });
});
