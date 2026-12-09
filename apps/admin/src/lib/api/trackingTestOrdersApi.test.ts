import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn() },
}));

import client from "@/lib/axios/client";
import {
  TRACKING_TEST_ORDERS_LIMIT,
  listTrackingTestOrders,
  readTrackingTestOrders,
  recordTrackingTestOrder,
  updateTrackingTestOrderResult,
} from "./trackingTestOrdersApi";

const ROW = {
  id: "652a3ed1d92d82000b8b5036",
  tested_at: "2026-10-28T09:15:00.000Z",
  platform: "ios",
  app_version: "1.0.12 (49)",
  device: "iPhone 15",
  shop_name: "Lazada TH",
  offer_id: 520,
  order_number: "LZD-555",
  result: "tracked",
  conversion_id: "763322654",
  recorded_by: "ops",
  result_updated_at: "2026-10-28T12:00:00.000Z",
  result_updated_by: "ops",
};

describe("trackingTestOrdersApi (#3133 B4)", () => {
  beforeEach(() => {
    vi.mocked(client.get).mockReset();
    vi.mocked(client.post).mockReset();
    vi.mocked(client.patch).mockReset();
  });

  it("says how many rows the server sent, read or not", async () => {
    vi.mocked(client.get).mockResolvedValue({
      data: { items: [ROW, { id: "x" }, null] },
    });
    const read = await readTrackingTestOrders();
    expect(read.rows).toHaveLength(1);
    expect(read.sent).toBe(3);
  });

  it("lists the log with the limit and drops rows it cannot read", async () => {
    vi.mocked(client.get).mockResolvedValue({
      data: { items: [ROW, { id: "x" }, null] },
    });
    const rows = await listTrackingTestOrders();
    expect(client.get).toHaveBeenCalledWith("/admin/tracking-test-orders", {
      params: { limit: TRACKING_TEST_ORDERS_LIMIT },
    });
    expect(rows).toEqual([
      {
        id: ROW.id,
        testedAt: ROW.tested_at,
        platform: "ios",
        appVersion: "1.0.12 (49)",
        device: "iPhone 15",
        shopName: "Lazada TH",
        offerId: 520,
        orderNumber: "LZD-555",
        result: "tracked",
        conversionId: "763322654",
        note: null,
        recordedBy: "ops",
        resultUpdatedAt: ROW.result_updated_at,
        resultUpdatedBy: "ops",
      },
    ]);
  });

  it("records with a trimmed snake_case body and leaves blank optional fields out", async () => {
    vi.mocked(client.post).mockResolvedValue({ data: ROW });
    await recordTrackingTestOrder({
      testedAt: "2026-10-28T09:15:00.000Z",
      platform: "android",
      appVersion: " 1.0.12 (131) ",
      device: "  ",
      shopName: " Shopee TH ",
      offerId: undefined,
      orderNumber: " 241028ABCD ",
      note: "",
    });
    expect(client.post).toHaveBeenCalledWith("/admin/tracking-test-orders", {
      tested_at: "2026-10-28T09:15:00.000Z",
      platform: "android",
      app_version: "1.0.12 (131)",
      shop_name: "Shopee TH",
      order_number: "241028ABCD",
    });
  });

  it("records a test order with its offer id", async () => {
    vi.mocked(client.post).mockResolvedValue({ data: ROW });
    await recordTrackingTestOrder({
      testedAt: "2026-10-28T09:15:00.000Z",
      platform: "ios",
      appVersion: "1.0.12 (49)",
      shopName: "Lazada TH",
      offerId: 520,
    });
    expect(client.post).toHaveBeenCalledWith("/admin/tracking-test-orders", {
      tested_at: "2026-10-28T09:15:00.000Z",
      platform: "ios",
      app_version: "1.0.12 (49)",
      shop_name: "Lazada TH",
      offer_id: 520,
    });
  });

  it("sets a result on the row's own path", async () => {
    vi.mocked(client.patch).mockResolvedValue({ data: ROW });
    await updateTrackingTestOrderResult(ROW.id, { result: "tracked" });
    expect(client.patch).toHaveBeenCalledWith(
      `/admin/tracking-test-orders/${ROW.id}/result`,
      { result: "tracked" },
    );
  });

  it("clears the partner record link with a null conversion_id", async () => {
    vi.mocked(client.patch).mockResolvedValue({ data: ROW });
    await updateTrackingTestOrderResult(ROW.id, {
      result: "tracked",
      conversionId: null,
    });
    expect(client.patch).toHaveBeenCalledWith(
      `/admin/tracking-test-orders/${ROW.id}/result`,
      { result: "tracked", conversion_id: null },
    );
  });

  it("fails loudly when a save answers something that is not a row", async () => {
    vi.mocked(client.post).mockResolvedValue({ data: {} });
    await expect(
      recordTrackingTestOrder({
        testedAt: "2026-10-28T09:15:00.000Z",
        platform: "ios",
        appVersion: "1.0.12",
        shopName: "Lazada TH",
      }),
    ).rejects.toThrow(/did not return/);
  });
});
