import { describe, expect, it, vi } from "vitest";

const mockClient = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock("@/lib/axios/client", () => ({ default: mockClient }));

import { getUntaggedOrdersWeekly } from "./untaggedOrdersApi";

describe("untaggedOrdersApi (#3130)", () => {
  it("reads the weekly counts and keeps only well-formed rows", async () => {
    mockClient.get.mockResolvedValueOnce({
      data: {
        timezone: "Asia/Bangkok",
        threshold: 5,
        alert_enabled: true,
        weeks: [
          {
            week: "2026-W40",
            starts_on: "2026-09-28",
            ends_on: "2026-10-04",
            total: 6,
            in_progress: true,
          },
          { week: 7 },
        ],
        rows: [
          {
            week: "2026-W40",
            network: "Involve Asia",
            offer_id: 5030,
            shop: "Lazada Talent",
            count: 6,
            previous_count: 1,
          },
          { week: "2026-W40", shop: "no count" },
        ],
      },
    });

    const report = await getUntaggedOrdersWeekly();

    expect(mockClient.get).toHaveBeenCalledWith(
      "/admin/untagged-orders/weekly",
    );
    expect(report).toEqual({
      threshold: 5,
      alertEnabled: true,
      weeks: [
        {
          week: "2026-W40",
          startsOn: "2026-09-28",
          endsOn: "2026-10-04",
          total: 6,
          inProgress: true,
        },
      ],
      rows: [
        {
          week: "2026-W40",
          network: "Involve Asia",
          offerId: 5030,
          shop: "Lazada Talent",
          count: 6,
          previousCount: 1,
          brandPageId: null,
        },
      ],
    });
  });

  it("reads an empty or unexpected body as no data, not a crash", async () => {
    mockClient.get.mockResolvedValueOnce({ data: null });

    await expect(getUntaggedOrdersWeekly()).resolves.toEqual({
      threshold: null,
      alertEnabled: false,
      weeks: [],
      rows: [],
    });
  });
});
