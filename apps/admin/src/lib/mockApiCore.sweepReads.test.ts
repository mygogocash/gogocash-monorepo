import { describe, expect, it } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";

/**
 * Reads the agent-contract sweep found the mock did not serve (#5728 review
 * round 1, M1): Store shops, Quest tasks and Referral payouts drew an error
 * block in place of their loaded part. Each answer copies the API's shape.
 */

const get = (path: string, role = "super_admin") =>
  handleMockApiRequest({
    method: "GET",
    path: path.split("/"),
    searchParams: new URLSearchParams(),
    body: undefined,
    role,
  });

describe("mock API > GET admin/catalog/brands (catalog.service listAdminBrands)", () => {
  it("answers every brand, shops and brands with no shop link, as the shops list is the ones with a link", async () => {
    const brands = (await get("admin/catalog/brands")).body as {
      _id: string;
      shop_slug?: string;
    }[];
    const shops = (await get("admin/catalog/shops")).body as {
      _id: string;
    }[];
    expect(brands.length).toBeGreaterThan(shops.length);
    expect(
      brands.filter((brand) => (brand.shop_slug ?? "") > "").map((b) => b._id),
    ).toEqual(shops.map((shop) => shop._id));
    expect(brands.some((brand) => !brand.shop_slug)).toBe(true);
  });
});

describe("mock API > GET point/quest-tasks/:questId/insights (QuestTaskInsightsService.getInsights)", () => {
  it("answers a quest with no recorded events as the API does: no task rows and zero totals", async () => {
    const answer = await get("point/quest-tasks/q_open_2026_06/insights");
    expect(answer).toEqual({
      status: 200,
      body: {
        tasks: [],
        totals: {
          clicks: 0,
          clickPeople: 0,
          clickPeopleAuthed: 0,
          views: 0,
          viewPeople: 0,
          clickThroughRatePct: null,
        },
      },
    });
  });

  it("is a viewer's read, as the API's @Roles('viewer')", async () => {
    expect(
      (await get("point/quest-tasks/q_open_2026_06/insights", "viewer")).status,
    ).toBe(200);
  });
});

describe("mock API > GET admin/partner-lists (PartnerListsService.status)", () => {
  it("answers both partners' short-list guard as the API does with a good run on record and nothing refused", async () => {
    const answer = await get("admin/partner-lists", "viewer");
    expect(answer.status).toBe(200);
    const { data } = answer.body as {
      data: {
        source: string;
        partner: string;
        last_good_count: number | null;
        minimum_count: number | null;
        refused: unknown;
        can_accept: boolean;
        cannot_accept_reason: string | null;
        last_accepted: unknown;
      }[];
    };
    expect(data.map((row) => [row.source, row.partner])).toEqual([
      ["involve", "Involve"],
      ["optimise", "Optimise"],
    ]);
    for (const row of data) {
      // shortListMinimum: 80% of the last good list, rounded up.
      expect(row.minimum_count).toBe(
        Math.ceil(((row.last_good_count ?? 0) * 80) / 100),
      );
      expect(row).toMatchObject({
        refused: null,
        can_accept: false,
        cannot_accept_reason: "nothing_refused",
        last_accepted: null,
      });
    }
  });
});

describe("mock API > GET point/referral-programme (ReferralProgrammeService.getForApp)", () => {
  it("answers the rate, limit, window, bonus switch and words the app card reads", async () => {
    const answer = await get("point/referral-programme", "viewer");
    expect(answer.status).toBe(200);
    expect(answer.body).toEqual({
      referral_bonus_percent: expect.any(Number),
      inviter_max_conversions: expect.any(Number),
      friend_purchase_window_days: 90,
      referral_bonus_enabled: expect.any(Boolean),
      copy: expect.any(Object),
    });
  });

  it("quotes the numbers the admin page saved, as the engine pays them", async () => {
    const admin = (await get("point/admin-referral-programme")).body as {
      referral_bonus_percent: number;
      reward: {
        inviter_max_conversions: number;
        referral_bonus_enabled: boolean;
      };
    };
    expect((await get("point/referral-programme")).body).toMatchObject({
      referral_bonus_percent: admin.referral_bonus_percent,
      inviter_max_conversions: admin.reward.inviter_max_conversions,
      referral_bonus_enabled: admin.reward.referral_bonus_enabled,
    });
  });
});
