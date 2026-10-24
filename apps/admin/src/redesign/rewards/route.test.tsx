import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import RewardPage from "@/app/(admin)/(others-pages)/reward/page";

import RewardsPage from "./RewardsPage";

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
  });
});
