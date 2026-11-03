import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import ExecutiveDashboardPage from "@/app/(admin)/(others-pages)/executive/page";
import ExecutiveDashboardPageClient from "@/app/(admin)/(others-pages)/executive/ExecutiveDashboardPageClient";

import ExecutiveOverview from "./ExecutiveOverview";

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/executive: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=executive-overview > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,executive-overview");
    const page = await ExecutiveDashboardPage(props);
    expect(isValidElement(page) && page.type).toBe(ExecutiveOverview);
  });

  it("given the piece unset > then the classic page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,dashboard");
    const page = await ExecutiveDashboardPage(props);
    expect(isValidElement(page) && page.type).toBe(
      ExecutiveDashboardPageClient,
    );
  });

  it("given no mix at all > then the classic page (fails closed)", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = await ExecutiveDashboardPage(props);
    expect(isValidElement(page) && page.type).toBe(
      ExecutiveDashboardPageClient,
    );
  });
});
