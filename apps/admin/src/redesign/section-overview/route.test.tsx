import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import InboxRoute from "@/app/(admin)/(others-pages)/inbox/page";
import MoneyRoute from "@/app/(admin)/(others-pages)/money/page";

import InboxOverviewPage from "./InboxOverviewPage";
import MoneyOverviewPage from "./MoneyOverviewPage";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/money and /inbox: the section-overview switch (founder, 10 Dec 2026)", () => {
  it("given the piece on > then each route draws its overview", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,section-overview");
    const money = MoneyRoute();
    const inbox = InboxRoute();
    expect(isValidElement(money) && money.type).toBe(MoneyOverviewPage);
    expect(isValidElement(inbox) && inbox.type).toBe(InboxOverviewPage);
  });

  it("given production's mix, which leaves the piece out > then both routes draw nothing", () => {
    vi.stubEnv(
      "NEXT_PUBLIC_ADMIN_DESIGN_MIX",
      "frame,auth,errors,account,admin-users",
    );
    expect(MoneyRoute()).toBeNull();
    expect(InboxRoute()).toBeNull();
  });
});
