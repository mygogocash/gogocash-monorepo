import { describe, expect, it } from "vitest";

import {
  buildQuestCampaignFormData,
  hasCompleteQuestBannerSet,
  nextQuestCampaignRequest,
  sanitizeQuestCampaignText,
  validateQuestCreateSchedule,
} from "./questCampaignFormData";

function file(name: string) {
  return new File([name], `${name}.png`, { type: "image/png" });
}

const REQUIRED_ONLY = {
  bannerEn: file("banner-en"),
  bannerTh: file("banner-th"),
  subBannerEn: file("sub-banner-en"),
  subBannerTh: file("sub-banner-th"),
  subBannerRightEn: null,
  subBannerRightTh: null,
};

describe("right sub banner slot", () => {
  it("given only the required banners > then the create gate is satisfied", () => {
    expect(hasCompleteQuestBannerSet(REQUIRED_ONLY)).toBe(true);
  });

  it("given a missing required banner > then the create gate still blocks", () => {
    expect(
      hasCompleteQuestBannerSet({ ...REQUIRED_ONLY, subBannerTh: null }),
    ).toBe(false);
  });

  it("given a right sub banner > then it is sent under its own multipart key", () => {
    const form = buildQuestCampaignFormData({
      ...REQUIRED_ONLY,
      subBannerRightEn: file("sub-banner-right-en"),
      subBannerRightTh: file("sub-banner-right-th"),
      requestKey: "quest-media:right-banner",
      campaignRevision: 1,
      configRevision: 1,
      startDate: "2026-08-01T00:01",
      endDate: "2026-08-31T23:59",
      facebookPage: "",
      facebookPost: "",
      line: "",
    });

    expect(form.get("sub_banner_right_en")).toBeInstanceOf(File);
    expect(form.get("sub_banner_right_th")).toBeInstanceOf(File);
    // The left slot must never be reused for the right one.
    expect(form.get("sub_banner_right_en")).not.toBe(form.get("sub_banner_en"));
  });

  it("given no right sub banner > then no empty key is sent", () => {
    const form = buildQuestCampaignFormData({
      ...REQUIRED_ONLY,
      requestKey: "quest-media:no-right-banner",
      campaignRevision: 1,
      configRevision: 1,
      startDate: "2026-08-01T00:01",
      endDate: "2026-08-31T23:59",
      facebookPage: "",
      facebookPost: "",
      line: "",
    });

    expect(form.has("sub_banner_right_en")).toBe(false);
    expect(form.has("sub_banner_right_th")).toBe(false);
  });
});

describe("questCampaignFormData", () => {
  it("sends command identity and only multipart File values for all four banners", () => {
    const banners = {
      bannerEn: file("banner-en"),
      bannerTh: file("banner-th"),
      subBannerEn: file("sub-banner-en"),
      subBannerTh: file("sub-banner-th"),
      subBannerRightEn: null,
      subBannerRightTh: null,
    };

    const form = buildQuestCampaignFormData({
      requestKey: "quest-media:test-command",
      campaignRevision: 4,
      configRevision: 7,
      questId: "quest-1",
      startDate: "2026-07-01T02:30:00.000Z",
      endDate: "2026-07-31T15:15:00.000Z",
      facebookPage: "",
      facebookPost: "",
      line: "",
      ...banners,
    });

    expect(form.get("request_key")).toBe("quest-media:test-command");
    expect(form.get("campaign_revision")).toBe("4");
    expect(form.get("expected_config_revision")).toBe("7");
    expect(form.get("_id")).toBe("quest-1");
    expect(form.has("status")).toBe(false);
    expect(form.has("reward_status")).toBe(false);
    expect(form.get("banner_en")).toBe(banners.bannerEn);
    expect(form.get("banner_th")).toBe(banners.bannerTh);
    expect(form.get("sub_banner_en")).toBe(banners.subBannerEn);
    expect(form.get("sub_banner_th")).toBe(banners.subBannerTh);
    expect(
      [...form.values()].filter((value) => value instanceof File),
    ).toHaveLength(4);
  });

  it("collapses the literal 'undefined'/'null'/whitespace campaign text to empty (fixes the corrupted quest editor fields)", () => {
    // Regression guard for the admin Quest editor (2026-07-23): quests whose
    // facebook_page/facebook_post/line were saved as the STRING "undefined"
    // rendered "undefined" in the editor and re-saved it. Sanitize so the bad
    // sentinels collapse to empty on save (and load).
    const form = buildQuestCampaignFormData({
      requestKey: "quest-media:test-command",
      campaignRevision: 0,
      configRevision: 0,
      questId: "quest-1",
      startDate: "2026-07-01T02:30:00.000Z",
      endDate: "2026-07-31T15:15:00.000Z",
      facebookPage: "undefined",
      facebookPost: "  null  ",
      line: "   ",
      bannerEn: null,
      bannerTh: null,
      subBannerEn: null,
      subBannerTh: null,
      subBannerRightEn: null,
      subBannerRightTh: null,
    });

    expect(form.get("facebook_page")).toBe("");
    expect(form.get("facebook_post")).toBe("");
    expect(form.get("line")).toBe("");
  });

  it("preserves and trims real campaign text", () => {
    const form = buildQuestCampaignFormData({
      requestKey: "quest-media:test-command",
      campaignRevision: 0,
      configRevision: 0,
      startDate: "2026-07-01T02:30:00.000Z",
      endDate: "2026-07-31T15:15:00.000Z",
      facebookPage: "  GoGoCashTH  ",
      facebookPost: "https://fb.com/post/123",
      line: "@gogocash",
      bannerEn: null,
      bannerTh: null,
      subBannerEn: null,
      subBannerTh: null,
      subBannerRightEn: null,
      subBannerRightTh: null,
    });

    expect(form.get("facebook_page")).toBe("GoGoCashTH");
    expect(form.get("facebook_post")).toBe("https://fb.com/post/123");
    expect(form.get("line")).toBe("@gogocash");
  });

  it("sanitizeQuestCampaignText normalizes sentinels and non-strings", () => {
    expect(sanitizeQuestCampaignText("undefined")).toBe("");
    expect(sanitizeQuestCampaignText("null")).toBe("");
    expect(sanitizeQuestCampaignText("  undefined  ")).toBe("");
    expect(sanitizeQuestCampaignText(undefined)).toBe("");
    expect(sanitizeQuestCampaignText(null)).toBe("");
    expect(sanitizeQuestCampaignText("  keep me ")).toBe("keep me");
  });

  it("refuses a legacy string banner instead of serializing it as upload proof", () => {
    expect(() =>
      buildQuestCampaignFormData({
        requestKey: "quest-media:test-command",
        campaignRevision: 0,
        configRevision: 0,
        startDate: "2026-07-01T02:30:00.000Z",
        endDate: "2026-07-31T15:15:00.000Z",
        facebookPage: "",
        facebookPost: "",
        line: "",
        bannerEn: "https://legacy.example/banner.png" as unknown as File,
        bannerTh: null,
        subBannerEn: null,
        subBannerTh: null,
        subBannerRightEn: null,
        subBannerRightTh: null,
      }),
    ).toThrow("Banner EN must be a newly selected image file.");
  });

  it("keeps a request key stable for an unchanged draft and rotates it after a change", () => {
    const ids = ["uuid-1", "uuid-2"];
    const first = nextQuestCampaignRequest(null, "fingerprint-a", () =>
      ids.shift()!,
    );
    const retry = nextQuestCampaignRequest(first, "fingerprint-a", () =>
      ids.shift()!,
    );
    const changed = nextQuestCampaignRequest(retry, "fingerprint-b", () =>
      ids.shift()!,
    );

    expect(retry).toBe(first);
    expect(changed.requestKey).not.toBe(first.requestKey);
    expect(changed.fingerprint).toBe("fingerprint-b");
  });

  describe("validateQuestCreateSchedule", () => {
    const now = new Date("2026-08-01T00:22:00.000Z");

    it("accepts a window that opens after now", () => {
      expect(
        validateQuestCreateSchedule(
          "2026-08-02T00:00:00.000Z",
          "2026-08-31T16:59:00.000Z",
          now,
        ),
      ).toBeNull();
    });

    it("rejects a window that already opened", () => {
      expect(
        validateQuestCreateSchedule(
          "2026-08-01T00:00:00.000Z",
          "2026-08-31T16:59:00.000Z",
          now,
        ),
      ).toBe(
        "The quest start time must be in the future. Tasks and rewards cannot be configured once the campaign has started.",
      );
    });

    it("rejects an end time that is not after the start", () => {
      expect(
        validateQuestCreateSchedule(
          "2026-08-02T00:00:00.000Z",
          "2026-08-02T00:00:00.000Z",
          now,
        ),
      ).toBe("The quest end time must be after its start time.");
    });

    it("rejects an unparseable window", () => {
      expect(validateQuestCreateSchedule("", "", now)).toBe(
        "Choose a valid quest start and end time.",
      );
    });
  });
});
