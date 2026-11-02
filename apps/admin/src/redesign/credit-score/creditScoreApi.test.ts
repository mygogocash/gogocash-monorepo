/**
 * Credit score, page 25 (#4211): the page's own reads and its one set-up
 * write, against the routes the API serves (credit-scores.controller.ts).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn() }));

vi.mock("@/lib/axios/client", () => ({ default: client }));

import {
  getCreditScorePage,
  getScoreDetail,
  getScoringConfig,
  saveScoringConfig,
} from "./creditScoreApi";

beforeEach(() => {
  client.get.mockReset();
  client.put.mockReset();
});

describe("creditScoreApi (#4211)", () => {
  it("lists from GET /admin/credit-scores with the query as it is", async () => {
    client.get.mockResolvedValue({
      data: {
        data: [
          { _id: "u1", username: "a", credit_score: 9, credit_tier: "Bronze" },
        ],
        meta: { total: 1 },
      },
    });
    const page = await getCreditScorePage({ page: 2, limit: 20, tier: "Gold" });
    expect(client.get).toHaveBeenCalledWith("/admin/credit-scores", {
      params: { page: 2, limit: 20, tier: "Gold" },
    });
    expect(page.total).toBe(1);
    expect(page.rows[0]).toMatchObject({ userId: "u1", score: 9 });
  });

  it("reads the set-up from GET /admin/credit-scores/config", async () => {
    client.get.mockResolvedValue({
      data: {
        tiers: [{ name: "Bronze", min_score: 0, max_score: 1000, color: "" }],
        weights: {
          conversion_count: 0.25,
          total_spend: 0.25,
          referral_count: 0.25,
          account_age_days: 0.25,
        },
        max_score: 1000,
      },
    });
    const config = await getScoringConfig();
    expect(client.get).toHaveBeenCalledWith("/admin/credit-scores/config");
    expect(config?.shape).toBe("api");
  });

  it("an unreadable set-up is an error, not an empty section", async () => {
    client.get.mockResolvedValue({ data: { nope: true } });
    await expect(getScoringConfig()).rejects.toThrow(
      "The server sent a scoring set-up this page cannot read.",
    );
  });

  it("saves with PUT /admin/credit-scores/config and the body as built", async () => {
    client.put.mockResolvedValue({ data: { ok: true } });
    await saveScoringConfig({ weights: { conversion_count: 1 } });
    expect(client.put).toHaveBeenCalledWith("/admin/credit-scores/config", {
      weights: { conversion_count: 1 },
    });
  });

  it("one member from GET /admin/credit-scores/:userId: the stored score and tier, and the breakdown", async () => {
    const breakdown = { weighted_conversion: 0.1 };
    client.get.mockResolvedValue({
      data: {
        user: { _id: "u 1", credit_score: 690, credit_tier: "Gold" },
        breakdown,
      },
    });
    const detail = await getScoreDetail("u 1");
    expect(client.get).toHaveBeenCalledWith("/admin/credit-scores/u%201");
    expect(detail).toEqual({ score: 690, tier: "Gold", breakdown });
  });

  it("no member is null: the mock answers null, the API 404", async () => {
    client.get.mockResolvedValueOnce({ data: null });
    expect(await getScoreDetail("u1")).toBeNull();
    client.get.mockRejectedValueOnce({ status: 404, data: {} });
    expect(await getScoreDetail("u1")).toBeNull();
    client.get.mockRejectedValueOnce({ status: 500, data: {} });
    await expect(getScoreDetail("u1")).rejects.toEqual({
      status: 500,
      data: {},
    });
  });
});
