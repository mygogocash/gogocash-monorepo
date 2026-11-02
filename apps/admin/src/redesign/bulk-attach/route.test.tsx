import { isValidElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import BulkAttachTrackingRoute from "@/app/(admin)/(others-pages)/brands/bulk-attach-tracking/page";
import BulkAttachTrackingClient from "@/components/brand/BulkAttachTrackingClient";

import BulkAttachPage from "./BulkAttachPage";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("/brands/bulk-attach-tracking: the design-mix switch (#4231)", () => {
  it("given NEXT_PUBLIC_ADMIN_DESIGN_MIX=bulk-attach > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,bulk-attach");
    const page = BulkAttachTrackingRoute();
    expect(isValidElement(page) && page.type).toBe(BulkAttachPage);
  });

  it("given the piece off > then the classic page, untouched", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "frame,stuck-links");
    const page = BulkAttachTrackingRoute();
    expect(isValidElement(page) && page.type).toBe(BulkAttachTrackingClient);
  });

  it("given the mix unset > then the classic page (fails closed)", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "");
    const page = BulkAttachTrackingRoute();
    expect(isValidElement(page) && page.type).toBe(BulkAttachTrackingClient);
  });

  it("given all > then the redesigned page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_DESIGN_MIX", "all");
    const page = BulkAttachTrackingRoute();
    expect(isValidElement(page) && page.type).toBe(BulkAttachPage);
  });
});
