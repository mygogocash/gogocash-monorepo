import type { NotificationCampaign } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  claimChecklist,
  describeCampaignError,
  draftFrom,
  draftIssues,
  EMPTY_DRAFT,
  formatIct,
  ictInputToIso,
  inputOf,
  isoToIctInput,
  needsApproval,
  persistedDraftKey,
  scheduleReviewCopy,
  splitCtaPath,
  type Draft,
} from "./campaignComposerModel";

const NOW = new Date("2026-09-27T00:00:00.000Z");

function inboxDraft(patch: Partial<Draft> = {}): Draft {
  return {
    ...EMPTY_DRAFT,
    name: "Songkran",
    titleEn: "Hi",
    bodyEn: "There",
    channels: { push: false, email: false, inbox: true },
    category: "service",
    ...patch,
  };
}

describe("Asia/Bangkok expiry conversion", () => {
  it("reads the picker value as ICT wall-clock time, whatever the browser zone", () => {
    expect(ictInputToIso("2026-10-01T09:00")).toBe("2026-10-01T02:00:00.000Z");
    expect(ictInputToIso("2026-10-01T03:30")).toBe("2026-09-30T20:30:00.000Z");
  });

  it("refuses values that are not a real date and time", () => {
    expect(ictInputToIso("")).toBeNull();
    expect(ictInputToIso("2026-02-30T09:00")).toBeNull();
    expect(ictInputToIso("2026-10-01T24:00")).toBeNull();
    expect(ictInputToIso("2026-10-01")).toBeNull();
  });

  it("shows a stored instant back in ICT", () => {
    expect(isoToIctInput("2026-10-01T02:00:00.000Z")).toBe("2026-10-01T09:00");
    expect(formatIct("2026-09-30T20:30:00.000Z")).toBe("01/10/2026, 03:30 ICT");
    expect(isoToIctInput("not a date")).toBe("");
    expect(formatIct(null)).toBe("");
  });
});

describe("splitCtaPath", () => {
  it("finds the allowlisted destination and the rest of the path", () => {
    expect(splitCtaPath("/shop/lazada")).toEqual({
      prefix: "/shop/",
      rest: "lazada",
    });
    expect(splitCtaPath("/brand?id=1")).toEqual({
      prefix: "/brand",
      rest: "?id=1",
    });
    expect(splitCtaPath("/wallet/updates")).toEqual({
      prefix: "/wallet",
      rest: "/updates",
    });
    expect(splitCtaPath("/wallet")).toEqual({ prefix: "/wallet", rest: "" });
  });

  it("does not treat a lookalike as an allowed destination", () => {
    expect(splitCtaPath("/brandnew")).toBeNull();
    expect(splitCtaPath("/account")).toBeNull();
    expect(splitCtaPath("/chat/support")).toBeNull();
  });
});

describe("inputOf", () => {
  it("never sends in-app fields when In-app is not ticked", () => {
    const input = inputOf({
      ...inboxDraft({
        category: "promotional",
        expiresAt: "2026-10-01T09:00",
        ctaEn: "Shop now",
        path: "/wallet",
      }),
      channels: { push: true, email: false, inbox: false },
    });
    expect(input.channels).toEqual(["push"]);
    expect(input).not.toHaveProperty("category");
    expect(input).not.toHaveProperty("expires_at");
    expect(input.copy.en).toEqual({ title: "Hi", body: "There" });
    expect(input.path).toBe("/wallet");
  });

  it("sends category, ICT expiry and per-locale button labels with In-app", () => {
    const input = inputOf(
      inboxDraft({
        channels: { push: true, email: false, inbox: true },
        expiresAt: "2026-10-01T09:00",
        path: "/shop/lazada",
        ctaEn: " Shop now ",
        titleTh: "สวัสดี",
        bodyTh: "ข้อความ",
        ctaTh: "ช้อปเลย",
        // Vietnamese is not written, so its label is not sent.
        ctaVi: "Mua ngay",
      }),
    );
    expect(input.channels).toEqual(["push", "inbox"]);
    expect(input.category).toBe("service");
    expect(input.expires_at).toBe("2026-10-01T02:00:00.000Z");
    expect(input.copy).toEqual({
      en: { title: "Hi", body: "There", cta_label: "Shop now" },
      th: { title: "สวัสดี", body: "ข้อความ", cta_label: "ช้อปเลย" },
    });
  });

  it("round-trips a saved in-app campaign without looking edited", () => {
    const campaign: NotificationCampaign = {
      id: "c1",
      name: "Songkran",
      status: "draft",
      copy: { en: { title: "Hi", body: "There", cta_label: "Open" } },
      audience: {},
      channels: ["inbox"],
      path: "/wallet/updates",
      category: "promotional",
      expires_at: "2026-10-01T02:00:00.000Z",
    };
    const draft = draftFrom(campaign);
    expect(draft.expiresAt).toBe("2026-10-01T09:00");
    expect(draft.channels).toEqual({ push: false, email: false, inbox: true });
    expect(inputOf(draft)).toMatchObject({
      channels: ["inbox"],
      category: "promotional",
      expires_at: "2026-10-01T02:00:00.000Z",
      path: "/wallet/updates",
    });
    expect(
      persistedDraftKey({ ...draft, scheduledAt: "2026-10-01T00:00" }),
    ).toBe(persistedDraftKey(draftFrom(campaign)));
  });

  it("reads a legacy campaign without channels as push only", () => {
    const draft = draftFrom({
      id: "c1",
      name: "Old",
      status: "draft",
      copy: { en: { title: "Hi", body: "There" } },
      audience: {},
    });
    expect(draft.channels).toEqual({ push: true, email: false, inbox: false });
  });
});

describe("draftIssues", () => {
  it("requires at least one channel, because an empty list means push", () => {
    expect(
      draftIssues(
        {
          ...EMPTY_DRAFT,
          channels: { push: false, email: false, inbox: false },
        },
        NOW,
      ),
    ).toContain("Pick at least one channel.");
  });

  it("mirrors the API update rules with In-app ticked", () => {
    expect(draftIssues(inboxDraft({ category: "" }), NOW)).toContain(
      "Choose Service or Promotional for an in-app update.",
    );
    expect(draftIssues(inboxDraft({ category: "promotional" }), NOW)).toContain(
      "A promotional update needs an end date.",
    );
    expect(
      draftIssues(inboxDraft({ expiresAt: "2027-01-10T09:00" }), NOW),
    ).toContain(
      "The end date must be after the send starts and at most 90 days later.",
    );
    expect(
      draftIssues(inboxDraft({ expiresAt: "2026-09-26T09:00" }), NOW),
    ).toContain(
      "The end date must be after the send starts and at most 90 days later.",
    );
    expect(draftIssues(inboxDraft({ ctaEn: "Open" }), NOW)).toContain(
      "A button label needs a destination. Pick one, or remove the label.",
    );
    expect(
      draftIssues(inboxDraft({ path: "/account", ctaEn: "Open" }), NOW),
    ).toContain(
      "That destination is not allowed for in-app updates. Pick one from the list.",
    );
    expect(
      draftIssues(
        inboxDraft({
          path: "/wallet",
          ctaEn: "Open",
          titleTh: "สวัสดี",
          bodyTh: "ข้อความ",
        }),
        NOW,
      ),
    ).toContain(
      "Add a button label in every language the update is written in.",
    );
  });

  it("passes a complete service update", () => {
    expect(
      draftIssues(
        inboxDraft({
          path: "/wallet/updates",
          ctaEn: "Open",
          expiresAt: "2026-10-01T09:00",
        }),
        NOW,
      ),
    ).toEqual([]);
  });

  it("does not apply in-app rules to a push-only campaign", () => {
    expect(
      draftIssues(
        {
          ...inboxDraft({ category: "", path: "/account" }),
          channels: { push: true, email: false, inbox: false },
        },
        NOW,
      ),
    ).toEqual([]);
  });
});

describe("claimChecklist", () => {
  it("flags claims, 'up to' and shop destinations", () => {
    const items = claimChecklist(
      inboxDraft({
        bodyEn: "Earn up to 12% back",
        path: "/shop/lazada",
        ctaEn: "Shop",
      }),
    );
    expect(items.map((item) => item.id)).toEqual([
      "claim",
      "up_to",
      "shop_rate",
    ]);
    expect(items[0]?.tone).toBe("attention");
  });

  it("says plainly when the copy makes no claim", () => {
    const items = claimChecklist(inboxDraft());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ id: "claim", tone: "ok" });
  });

  it("lists the promotional requirements", () => {
    const ids = claimChecklist(inboxDraft({ category: "promotional" })).map(
      (item) => item.id,
    );
    expect(ids).toContain("promotional");
  });
});

describe("needsApproval", () => {
  const base: NotificationCampaign = {
    id: "c1",
    name: "x",
    status: "draft",
    copy: { en: { title: "Hi", body: "Earn 5%" } },
    audience: {},
  };

  it("trusts the API flag when present", () => {
    expect(needsApproval({ ...base, approval_required: false })).toBe(false);
    expect(needsApproval({ ...base, approval_required: true })).toBe(true);
  });

  it("falls back to the contract rule on an older API", () => {
    expect(needsApproval(base)).toBe(false);
    expect(needsApproval({ ...base, channels: ["inbox"] })).toBe(true);
    expect(
      needsApproval({
        ...base,
        copy: { en: { title: "Hi", body: "There" } },
        category: "promotional",
      }),
    ).toBe(true);
  });
});

describe("describeCampaignError", () => {
  it("maps a stable API code to staff copy with a next step", () => {
    const described = describeCampaignError({
      status: 409,
      data: {
        statusCode: 409,
        code: "PROMO_UPDATES_LOCKED",
        message: "server text",
      },
    });
    expect(described.code).toBe("PROMO_UPDATES_LOCKED");
    expect(described.message).toMatch(/locked until the legal review/i);
    expect(described.message).not.toContain("server text");
  });

  it("reads the raw axios shape too", () => {
    expect(
      describeCampaignError({
        response: { status: 503, data: { code: "CAMPAIGN_INBOX_DISABLED" } },
      }).code,
    ).toBe("CAMPAIGN_INBOX_DISABLED");
  });

  it("falls back to the API message for an error without a known code", () => {
    const described = describeCampaignError({
      status: 409,
      data: { message: "The audience now resolves to 3 member(s)." },
    });
    expect(described.code).toBeNull();
    expect(described.status).toBe(409);
    expect(described.message).toBe("The audience now resolves to 3 member(s).");
  });
});

describe("scheduleReviewCopy", () => {
  it("explains every parked-schedule reason", () => {
    expect(
      scheduleReviewCopy({
        schedule_review_reason: "audience_drift",
        scheduled_recipient_count: 100,
        schedule_actual_recipient_count: 120,
      }),
    ).toMatch(/changed from 100 to 120/);
    expect(
      scheduleReviewCopy({ schedule_review_reason: "promo_locked" }),
    ).toMatch(/Promotional updates are locked/);
    expect(
      scheduleReviewCopy({ schedule_review_reason: "inbox_disabled" }),
    ).toMatch(/In-app updates are switched off/);
    expect(
      scheduleReviewCopy({ schedule_review_reason: "approval_required" }),
    ).toMatch(/second admin/);
    expect(
      scheduleReviewCopy({ schedule_review_reason: "update_invalid" }),
    ).toMatch(/end date/);
    expect(scheduleReviewCopy({})).toMatch(/scheduled send was blocked/);
  });
});
