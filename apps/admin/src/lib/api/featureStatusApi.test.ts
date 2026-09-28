import { describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: mockClient }));

import { featureReportedOff, getFeatureStatus } from "./featureStatusApi";

describe("featureStatusApi (#2886)", () => {
  it("getFeatureStatus__maps_the_switches_and_featureReportedOff_only_trusts_an_explicit_off", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        features: [
          {
            key: "brand_affiliate_linking",
            label: "Link a brand",
            enabled: false,
            when_off: "Engineering must finish a one-time step.",
          },
          {
            key: "quest_revisions",
            label: "Revisions",
            enabled: true,
            when_off: "x",
          },
          { label: "no key" },
        ],
      },
    });

    const features = await getFeatureStatus();

    expect(mockClient.get).toHaveBeenCalledWith("/admin/feature-status");
    expect(features).toEqual([
      {
        key: "brand_affiliate_linking",
        label: "Link a brand",
        enabled: false,
        whenOff: "Engineering must finish a one-time step.",
      },
      {
        key: "quest_revisions",
        label: "Revisions",
        enabled: true,
        whenOff: "x",
      },
    ]);
    expect(
      featureReportedOff(features, "brand_affiliate_linking")?.whenOff,
    ).toBe("Engineering must finish a one-time step.");
    expect(featureReportedOff(features, "quest_revisions")).toBeNull();
    // Not reported, or not loaded yet: unknown, so nothing is blocked.
    expect(featureReportedOff(features, "missing_order_evidence")).toBeNull();
    expect(featureReportedOff(undefined, "brand_affiliate_linking")).toBeNull();
  });
});
