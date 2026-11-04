import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { metadata as layoutMetadata } from "@/app/(admin)/(others-pages)/executive/layout";
import ExecutiveDashboardPage, {
  generateMetadata,
} from "@/app/(admin)/(others-pages)/executive/page";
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

describe("/executive: the browser tab's title", () => {
  it("given the piece set > then the tab says the page's name, as the menu and the header do", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,executive-overview");
    expect(generateMetadata()).toEqual({
      title: "Executive overview | GoGoCash Admin",
    });
  });

  it("given the piece unset or no mix > then the classic page keeps its own title, untouched", () => {
    expect(layoutMetadata.title).toBe("Executive dashboard | GoGoCash Admin");
    for (const mix of ["frame,dashboard", ""]) {
      vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", mix);
      expect([mix, generateMetadata()]).toEqual([mix, {}]);
    }
  });
});
