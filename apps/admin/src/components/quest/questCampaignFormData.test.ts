import { QUEST_MEDIA_SLOTS } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { QUEST_BANNER_FIELDS } from "./questBannerFields";
import {
  bannerOnlyCampaignInput,
  clearedQuestBanners,
  questCampaignFingerprint,
  buildQuestCampaignFormData,
  hasPendingQuestBanner,
  hasCompleteQuestBannerSet,
  questRequiredBannerPresence,
  nextQuestCampaignRequest,
  sanitizeQuestCampaignText,
  validateQuestCreateSchedule,
} from "./questCampaignFormData";
import type { QuestCampaignBannerDraft } from "./questCampaignFormData";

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
  cardBannerEn: null,
  cardBannerTh: null,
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
      cardBannerEn: null,
      cardBannerTh: null,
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

/**
 * GGQ is the monthly campaign and runs one at a time. A sponsor quest is a
 * different product — its own leaderboard, its own prizes — so it runs
 * alongside GGQ and alongside other sponsor quests on purpose, and the API's
 * window rule narrows by this field.
 *
 * Absent already means GGQ on the server, for every quest that predates the
 * field. So the field is sent ONLY for a sponsor quest: sending "ggq"
 * explicitly would change the replay identity of every ordinary create for no
 * gain.
 */
describe("quest kind", () => {
  const base = {
    requestKey: "quest-media:kind",
    campaignRevision: 0,
    configRevision: 0,
    startDate: "2026-07-01T02:30:00.000Z",
    endDate: "2026-07-31T15:15:00.000Z",
    facebookPage: "",
    facebookPost: "",
    line: "",
    ...REQUIRED_ONLY,
  };

  it("given a sponsor quest > then the kind is sent", () => {
    const form = buildQuestCampaignFormData({ ...base, questType: "sponsor" });

    expect(form.get("quest_type")).toBe("sponsor");
  });

  it("given an ordinary GGQ > then no kind is sent", () => {
    expect(buildQuestCampaignFormData(base).has("quest_type")).toBe(false);
    expect(
      buildQuestCampaignFormData({ ...base, questType: "ggq" }).has(
        "quest_type",
      ),
    ).toBe(false);
  });

  it("given a GGQ > then the replay fingerprint is unchanged by the new field", () => {
    // A changed fingerprint on every existing quest would make the first save
    // after deploy look like a different command.
    expect(questCampaignFingerprint({ ...base, questType: "ggq" })).toBe(
      questCampaignFingerprint(base),
    );
  });

  it("given a sponsor quest > then it is a different command from the same GGQ", () => {
    expect(
      questCampaignFingerprint({ ...base, questType: "sponsor" }),
    ).not.toBe(questCampaignFingerprint(base));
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
      cardBannerEn: null,
      cardBannerTh: null,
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
      cardBannerEn: null,
      cardBannerTh: null,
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
      cardBannerEn: null,
      cardBannerTh: null,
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
        cardBannerEn: null,
        cardBannerTh: null,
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

describe("bannerOnlyCampaignInput", () => {
  const saved = {
    startDate: "2026-08-01T00:00",
    endDate: "2026-08-31T23:59",
    facebookPage: "saved-page",
    facebookPost: "saved-post",
    line: "saved-line",
    bannerEn: null,
    bannerTh: null,
    subBannerEn: null,
    subBannerTh: null,
    subBannerRightEn: null,
    subBannerRightTh: null,
    cardBannerEn: null,
    cardBannerTh: null,
  };

  const editedDraft = {
    startDate: "2027-01-01T00:00",
    endDate: "2027-02-01T00:00",
    facebookPage: "UNSAVED EDIT",
    facebookPost: "UNSAVED EDIT",
    line: "UNSAVED EDIT",
    bannerEn: file("new-banner-en"),
    bannerTh: null,
    subBannerEn: null,
    subBannerTh: null,
    subBannerRightEn: null,
    subBannerRightTh: null,
    cardBannerEn: null,
    cardBannerTh: null,
  };

  // The whole point of the separate submit. `questPatch` unconditionally
  // $sets start_date, end_date and the social links on every campaign save,
  // so if this read the draft it would silently commit text edits the
  // operator had not chosen to save.
  it("takes schedule and text from the saved quest, never the draft", () => {
    const input = bannerOnlyCampaignInput(saved, editedDraft);

    expect(input).toMatchObject({
      startDate: "2026-08-01T00:00",
      endDate: "2026-08-31T23:59",
      facebookPage: "saved-page",
      facebookPost: "saved-post",
      line: "saved-line",
    });
  });

  it("takes the pending images from the draft", () => {
    const input = bannerOnlyCampaignInput(saved, editedDraft);

    expect(input.bannerEn).toBe(editedDraft.bannerEn);
    expect(input.bannerTh).toBeNull();
  });

  it("round-trips through buildQuestCampaignFormData with the saved values", () => {
    const form = buildQuestCampaignFormData({
      ...bannerOnlyCampaignInput(saved, editedDraft),
      requestKey: "quest-media:test",
      campaignRevision: 3,
      configRevision: 2,
      questId: "quest-1",
    });

    expect(form.get("facebook_page")).toBe("saved-page");
    expect(form.get("start_date")).toBe("2026-08-01T00:00");
    expect(form.get("campaign_revision")).toBe("3");
    expect(form.get("banner_en")).toBe(editedDraft.bannerEn);
    expect(form.get("banner_th")).toBeNull();
  });
});

describe("hasPendingQuestBanner", () => {
  it("is false when no slot holds a file", () => {
    expect(
      hasPendingQuestBanner({
        bannerEn: null,
        bannerTh: null,
        subBannerEn: null,
        subBannerTh: null,
        subBannerRightEn: null,
        subBannerRightTh: null,
        cardBannerEn: null,
        cardBannerTh: null,
      }),
    ).toBe(false);
  });

  it.each([
    "bannerEn",
    "bannerTh",
    "subBannerEn",
    "subBannerTh",
    "subBannerRightEn",
    "subBannerRightTh",
  ] as const)("is true when only %s holds a file", (slot) => {
    expect(
      hasPendingQuestBanner({
        bannerEn: null,
        bannerTh: null,
        subBannerEn: null,
        subBannerTh: null,
        subBannerRightEn: null,
        subBannerRightTh: null,
        cardBannerEn: null,
        cardBannerTh: null,
        [slot]: file(slot),
      }),
    ).toBe(true);
  });
});

/**
 * Parity with the slot registry.
 *
 * These build their inputs FROM the registry rather than listing six slots, so
 * a seventh flows in on its own. A test that restated the slots would be a
 * fourth copy of the thing it is supposed to be fencing.
 */
describe("banner slots track QUEST_MEDIA_SLOTS", () => {
  const BASE_TEXT = {
    requestKey: "quest-media:parity",
    campaignRevision: 1,
    configRevision: 1,
    startDate: "2026-08-01T00:01",
    endDate: "2026-08-31T23:59",
    facebookPage: "",
    facebookPost: "",
    line: "",
  };

  function draftWith(picked: (slotKey: string) => File | null) {
    return Object.fromEntries(
      QUEST_BANNER_FIELDS.map((field) => [
        field.draftKey,
        picked(field.slotKey),
      ]),
    ) as QuestCampaignBannerDraft;
  }

  const ALL_SLOTS = draftWith((slotKey) => file(slotKey));
  const NO_SLOTS = draftWith(() => null);

  // The failure this whole block exists for: a slot the editor renders but the
  // form never appends. The operator picks a file, saves, and nothing uploads.
  it("appends one multipart field per registry slot", () => {
    const form = buildQuestCampaignFormData({ ...BASE_TEXT, ...ALL_SLOTS });

    const registryKeys: readonly string[] = QUEST_MEDIA_SLOTS.map(
      (slot) => slot.key,
    );
    expect(
      [...form.keys()].filter((key) => registryKeys.includes(key)),
    ).toEqual(registryKeys);
  });

  it.each(QUEST_MEDIA_SLOTS.map((slot) => slot.key))(
    "sends the file picked for %s under that exact key",
    (slotKey) => {
      const form = buildQuestCampaignFormData({ ...BASE_TEXT, ...ALL_SLOTS });

      expect((form.get(slotKey) as File).name).toBe(`${slotKey}.png`);
    },
  );

  it("gates creates on exactly the registry's required slots", () => {
    const requiredOnly = draftWith((slotKey) =>
      QUEST_MEDIA_SLOTS.find((slot) => slot.key === slotKey)?.required
        ? file(slotKey)
        : null,
    );

    expect(hasCompleteQuestBannerSet(requiredOnly)).toBe(true);
    expect(hasCompleteQuestBannerSet(NO_SLOTS)).toBe(false);
  });

  it.each(
    QUEST_MEDIA_SLOTS.filter((slot) => slot.required).map((slot) => slot.key),
  )("blocks the create when required slot %s is missing", (slotKey) => {
    const field = QUEST_BANNER_FIELDS.find((item) => item.slotKey === slotKey)!;

    expect(
      hasCompleteQuestBannerSet({ ...ALL_SLOTS, [field.draftKey]: null }),
    ).toBe(false);
  });

  /*
   * A slot missing from the fingerprint is the quietest failure of the set:
   * the request key would not rotate when only that image changed, so the
   * idempotency check would treat the save as a replay of the previous one
   * and the new file would never land.
   */
  it.each(QUEST_MEDIA_SLOTS.map((slot) => slot.key))(
    "changes the request fingerprint when %s changes",
    (slotKey) => {
      const field = QUEST_BANNER_FIELDS.find(
        (item) => item.slotKey === slotKey,
      )!;
      const base = { ...BASE_TEXT, ...NO_SLOTS, questId: "quest-1" };

      expect(questCampaignFingerprint(base)).not.toBe(
        questCampaignFingerprint({
          ...base,
          [field.draftKey]: file(slotKey),
        }),
      );
    },
  );

  /**
   * The name is what an operator types to tell two campaigns apart, so a
   * rename has to travel and has to count as a different request.
   *
   * Leaving it out of the fingerprint is the subtle half: the request key is
   * derived from it, so a rename-only save would reuse the previous key, the
   * API would recognise a replay, and the new name would never land — with
   * the admin reporting a successful save.
   */
  it("sends the quest name", () => {
    const form = buildQuestCampaignFormData({
      ...BASE_TEXT,
      ...NO_SLOTS,
      name: "GGQ August 2026",
    });

    expect(form.get("name")).toBe("GGQ August 2026");
  });

  it("omits the name entirely when the operator left it blank", () => {
    const form = buildQuestCampaignFormData({
      ...BASE_TEXT,
      ...NO_SLOTS,
      name: "   ",
    });

    expect(form.has("name")).toBe(false);
  });

  it("changes the request fingerprint when only the name changes", () => {
    const base = { ...BASE_TEXT, ...NO_SLOTS, questId: "quest-1" };

    expect(
      questCampaignFingerprint({ ...base, name: "GGQ July 2026" }),
    ).not.toBe(questCampaignFingerprint({ ...base, name: "GGQ August 2026" }));
  });

  // The post-save reset in QuestTable used to restate the six keys inline.
  // Spreading the draft first meant a seventh slot typechecked while never
  // being cleared, so its file stayed selected and re-uploaded on the next save.
  it("clears exactly the registry's slots, so none is left holding a file", () => {
    expect(clearedQuestBanners()).toEqual(NO_SLOTS);
    expect(Object.keys(clearedQuestBanners())).toEqual(
      QUEST_BANNER_FIELDS.map((field) => field.draftKey),
    );
  });

  it("returns a fresh object each call, never a shared one to mutate", () => {
    expect(clearedQuestBanners()).not.toBe(clearedQuestBanners());
  });

  it("names a rejected slot with the registry's own label", () => {
    const field = QUEST_BANNER_FIELDS[0];

    expect(() =>
      buildQuestCampaignFormData({
        ...BASE_TEXT,
        ...NO_SLOTS,
        [field.draftKey]: "not-a-file",
      }),
    ).toThrow(field.label);
  });
});

/**
 * Readiness for a quest that already exists.
 *
 * `hasCompleteQuestBannerSet` only sees files the operator picked in this
 * session, which is the right question while creating and the wrong one the
 * moment a quest has saved artwork of its own.
 */
describe("questRequiredBannerPresence", () => {
  const NO_FILES: QuestCampaignBannerDraft = {
    bannerEn: null,
    bannerTh: null,
    subBannerEn: null,
    subBannerTh: null,
    subBannerRightEn: null,
    subBannerRightTh: null,
    cardBannerEn: null,
    cardBannerTh: null,
  };

  const ALL_SAVED = {
    banner_en: "https://cdn.example/main-en.png",
    banner_th: "https://cdn.example/main-th.png",
    sub_banner_en: "https://cdn.example/left-en.png",
    sub_banner_th: "https://cdn.example/left-th.png",
  };

  it("given every required slot saved and nothing picked > then all four read present", () => {
    expect(questRequiredBannerPresence(ALL_SAVED, NO_FILES)).toEqual({
      mainEn: true,
      mainTh: true,
      subLeftEn: true,
      subLeftTh: true,
    });
  });

  /**
   * The June 2026 quest. Every required slot is an empty string, the banner
   * panel says NOT SET four times, and step 1 still read "Dates and artwork
   * set" because the editor passed a hardcoded true.
   */
  it("given a quest saved with empty banner URLs > then none reads present", () => {
    expect(
      questRequiredBannerPresence(
        {
          banner_en: "",
          banner_th: "",
          sub_banner_en: "",
          sub_banner_th: "",
        },
        NO_FILES,
      ),
    ).toEqual({
      mainEn: false,
      mainTh: false,
      subLeftEn: false,
      subLeftTh: false,
    });
  });

  it("given a URL of nothing but whitespace > then that slot is not counted as artwork", () => {
    expect(
      questRequiredBannerPresence({ ...ALL_SAVED, banner_th: "   " }, NO_FILES)
        .mainTh,
    ).toBe(false);
  });

  it("given a slot missing from the response entirely > then it reads absent rather than throwing", () => {
    expect(questRequiredBannerPresence({}, NO_FILES)).toEqual({
      mainEn: false,
      mainTh: false,
      subLeftEn: false,
      subLeftTh: false,
    });
    expect(questRequiredBannerPresence(null, NO_FILES).mainEn).toBe(false);
  });

  /**
   * A replacement picked but not yet saved still counts: the operator has
   * supplied the artwork, and telling them it is missing would send them
   * looking for a file they already chose.
   */
  it("given an empty saved slot with a file waiting > then that slot reads present", () => {
    expect(
      questRequiredBannerPresence(
        { ...ALL_SAVED, sub_banner_en: "" },
        { ...NO_FILES, subBannerEn: file("replacement") },
      ).subLeftEn,
    ).toBe(true);
  });

  it("given only the optional right-hand slots > then required readiness is unaffected", () => {
    expect(
      questRequiredBannerPresence(ALL_SAVED, {
        ...NO_FILES,
        subBannerRightEn: file("promo-en"),
      }),
    ).toEqual({
      mainEn: true,
      mainTh: true,
      subLeftEn: true,
      subLeftTh: true,
    });
  });
});
