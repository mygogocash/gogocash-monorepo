import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import PointsPage from "@/app/(admin)/(others-pages)/points/page";
import CreatePointsForm from "@/components/points/CreatePointsForm";
import QuestSubNav from "@/components/quest/QuestSubNav";

import GivePointsPage from "./GivePointsPage";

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

describe("/points: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=give-points > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,give-points");
    const page = await PointsPage(props);
    expect(isValidElement(page) && page.type).toBe(GivePointsPage);
  });

  it("given all > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = await PointsPage(props);
    expect(isValidElement(page) && page.type).toBe(GivePointsPage);
  });

  it.each([
    ["unset", undefined],
    ["another piece", "frame,rank-prizes"],
  ])(
    "given the piece %s > then the old page, untouched",
    async (_case, mix) => {
      if (mix === undefined) vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
      else vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      const page = await PointsPage(props);
      expect(isValidElement(page) && page.type).not.toBe(GivePointsPage);
      expect(findElement(page, QuestSubNav)).not.toBeNull();
      expect(findElement(page, CreatePointsForm)).not.toBeNull();
    },
  );
});
