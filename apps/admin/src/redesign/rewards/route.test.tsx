import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RewardPage from "@/app/(admin)/(others-pages)/reward/page";
import QuestSubNav from "@/components/quest/QuestSubNav";
import CreateRewardForm from "@/components/reward/CreateRewardForm";

import RewardsPage from "./RewardsPage";

// Walks a server page's element tree through `children` (arrays too) and `legacy`.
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
  const p = node.props as { children?: ReactNode; legacy?: ReactNode };
  return findElement(p.legacy, type) ?? findElement(p.children, type);
}

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/reward: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=rewards > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,rewards");
    const page = await RewardPage(props);
    expect(isValidElement(page) && page.type).toBe(RewardsPage);
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,withdraw");
    const page = await RewardPage(props);
    expect(isValidElement(page) && page.type).not.toBe(RewardsPage);
    expect(findElement(page, QuestSubNav)).not.toBeNull();
    expect(findElement(page, CreateRewardForm)).not.toBeNull();
  });
});
