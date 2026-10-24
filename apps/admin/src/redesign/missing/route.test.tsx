import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import MissingOrdersPage from "@/app/(admin)/(others-pages)/missing-orders/page";

import MissingConversionsRoute from "./MissingConversionsPage";

const props = {
  params: Promise.resolve({}),
  searchParams: Promise.resolve({}),
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/missing-orders: the design-mix switch", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=missing > then the redesigned page", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,missing");
    const page = await MissingOrdersPage(props);
    expect(isValidElement(page) && page.type).toBe(MissingConversionsRoute);
  });

  it("given the piece off > then the old page, untouched", async () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,withdraw");
    const page = await MissingOrdersPage(props);
    expect(isValidElement(page) && page.type).not.toBe(MissingConversionsRoute);
  });
});
