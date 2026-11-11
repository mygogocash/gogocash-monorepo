import type { NotificationCampaign } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { EMPTY_VALUE } from "../format";
import {
  EMPTY_CAMPAIGN_DRAFT,
  approvedLine,
  audienceKey,
  audienceWords,
  bangkokLine,
  bangkokParts,
  campaignCardTitle,
  campaignFrames,
  campaignInput,
  campaignPill,
  canWriteCampaigns,
  canSeeMemberEmails,
  cancelDialog,
  channelWords,
  draftOf,
  draftProblems,
  filterCampaigns,
  inAppHoldsSend,
  isWriteRefused,
  isWaitingForSecondAdmin,
  mayApprove,
  maskEmail,
  maySend,
  promoHoldsSend,
  readableCopies,
  writeRefusalWords,
  savedLine,
  scheduleDialog,
  sendDialog,
  unconfirmedSaveLine,
  type CampaignDraft,
  type Viewer,
} from "./campaignsModel";

/** 15/11/2026 12:00 in Bangkok. */
const NOW = Date.parse("2026-11-15T05:00:00.000Z");

function campaign(
  over: Partial<NotificationCampaign> = {},
): NotificationCampaign {
  return {
    id: "cmp-0001-aaaaaaaa",
    name: "Songkran cashback week",
    status: "draft",
    copy: {
      en: {
        title: "Cashback week is here",
        body: "Shop your favourite brands.",
      },
    },
    audience: { markets: ["TH"] },
    channels: ["push"],
    scheduled_at: null,
    sent_at: null,
    recipient_count: 0,
    approval_required: true,
    created_by: "admin-b",
    updated_by: "admin-b",
    created_at: "2026-11-01T03:00:00.000Z",
    updated_at: "2026-11-01T03:00:00.000Z",
    ...over,
  };
}

function viewer(over: Partial<Viewer> = {}): Viewer {
  return {
    id: "admin-a",
    apiRole: "superadmin",
    can: () => false,
    canMutateGlobal: true,
    ...over,
  };
}

const BASE: CampaignDraft = {
  ...EMPTY_CAMPAIGN_DRAFT,
  name: "N",
  title: { en: "T" },
  message: { en: "M" },
};

describe("campaignsModel (#4239)", () => {
  it("reads Bangkok time whatever the machine's zone", () => {
    expect(bangkokParts("2026-11-20T03:00:00.000Z")).toEqual({
      date: "20/11/2026",
      time: "10:00",
    });
    expect(bangkokLine("2026-10-31T18:00:00.000Z")).toBe("01/11/2026 · 01:00");
    expect(bangkokLine(null)).toBe(EMPTY_VALUE);
  });

  it("titles a phone card by the name and when it was made, so two campaigns with one name read apart (#5707 review round 1, L4)", () => {
    expect(campaignCardTitle(campaign())).toBe(
      "Campaign Songkran cashback week, created 01/11/2026 · 10:00",
    );
    expect(
      campaignCardTitle(campaign({ created_at: "2026-11-02T03:00:00.000Z" })),
    ).toBe("Campaign Songkran cashback week, created 02/11/2026 · 10:00");
    // No creation time on a legacy row: its ID tells it apart instead.
    expect(campaignCardTitle(campaign({ created_at: undefined }))).toBe(
      "Campaign Songkran cashback week, ID cmp-0001-aaaaaaaa",
    );
    expect(campaignCardTitle(campaign({ name: " " }))).toBe(
      "Campaign with no name, created 01/11/2026 · 10:00",
    );
  });

  it("waits for a second admin only when the API says so for this campaign (D5), never by a rule of its own", () => {
    expect(isWaitingForSecondAdmin(campaign())).toBe(true);
    expect(
      isWaitingForSecondAdmin(campaign({ approval_required: false })),
    ).toBe(false);
    // A row with no answer is not guessed from its category or its copy.
    expect(
      isWaitingForSecondAdmin(
        campaign({
          approval_required: undefined,
          category: "promotional",
          channels: ["inbox"],
        }),
      ),
    ).toBe(false);
    expect(isWaitingForSecondAdmin(campaign({ approved_by: "admin-c" }))).toBe(
      false,
    );
    expect(isWaitingForSecondAdmin(campaign({ status: "sending" }))).toBe(
      false,
    );
    expect(campaignPill(campaign())).toEqual({
      label: "Waiting for a second admin",
      tone: "warning",
    });
    expect(campaignPill(campaign({ approved_by: "admin-c" }))).toEqual({
      label: "Approved",
      tone: "positive",
    });
    expect(
      campaignPill(
        campaign({ status: "review_required", approval_required: false }),
      ),
    ).toEqual({ label: "Needs review", tone: "review" });
    expect(campaignPill(campaign({ status: "sent" }))).toEqual({
      label: "Sent",
      tone: "positive",
    });
  });

  it("never offers Approve to the writer, the last editor, an unknown admin, or a role the API refuses", () => {
    const approver = viewer({ apiRole: "approver" });
    expect(mayApprove(campaign(), approver)).toBe(true);
    expect(mayApprove(campaign({ created_by: "admin-a" }), approver)).toBe(
      false,
    );
    expect(mayApprove(campaign({ updated_by: "admin-a" }), approver)).toBe(
      false,
    );
    expect(
      mayApprove(campaign(), viewer({ apiRole: "approver", id: null })),
    ).toBe(false);
    expect(mayApprove(campaign(), viewer({ apiRole: "support" }))).toBe(false);
    expect(
      mayApprove(
        campaign(),
        viewer({ apiRole: "approver", canMutateGlobal: false }),
      ),
    ).toBe(false);
    expect(
      mayApprove(
        campaign(),
        viewer({
          apiRole: "growth-lead",
          can: (permission) => permission === "notification:approve",
        }),
      ),
    ).toBe(true);
    expect(mayApprove(campaign({ approval_required: false }), approver)).toBe(
      false,
    );
  });

  it("writes need support and notification:manage at head office; Send waits for the second admin and the switch", () => {
    expect(canWriteCampaigns(viewer({ apiRole: "viewer" }))).toBe(false);
    expect(canWriteCampaigns(viewer({ apiRole: "support" }))).toBe(true);
    expect(
      canWriteCampaigns(viewer({ apiRole: "support", canMutateGlobal: false })),
    ).toBe(false);
    expect(
      canWriteCampaigns(
        viewer({
          apiRole: "growth-lead",
          can: (permission) => permission === "notification:manage",
        }),
      ),
    ).toBe(true);
    const plain = campaign({ approval_required: false });
    expect(maySend(plain, viewer({ apiRole: "support" }), true)).toBe("on");
    expect(maySend(plain, viewer({ apiRole: "support" }), false)).toBe("off");
    expect(maySend(campaign(), viewer({ apiRole: "support" }), true)).toBe(
      "hidden",
    );
    expect(maySend(plain, viewer({ apiRole: "viewer" }), true)).toBe("hidden");
    expect(
      maySend(
        campaign({ approval_required: false, status: "sent" }),
        viewer(),
        true,
      ),
    ).toBe("hidden");
  });

  it("counts the four frames from the list, sent this month in Bangkok time, and filters by frame, status and search", () => {
    const list = [
      campaign(),
      campaign({ id: "c2", name: "Payday reminder", approval_required: false }),
      campaign({ id: "c3", status: "scheduled", approval_required: false }),
      // 1 November 01:00 in Bangkok, still October in UTC.
      campaign({
        id: "c4",
        status: "sent",
        sent_at: "2026-10-31T18:00:00.000Z",
      }),
      campaign({
        id: "c5",
        status: "sent",
        sent_at: "2026-10-20T05:00:00.000Z",
      }),
    ];
    expect(
      campaignFrames(list, NOW).map((frame) => [
        frame.key,
        frame.value,
        frame.unit,
      ]),
    ).toEqual([
      ["drafts", "2", "campaigns"],
      ["scheduled", "1", "campaign"],
      ["waiting", "1", "campaign"],
      ["sent-month", "1", "campaign"],
    ]);
    const all = { frame: null, status: "all" as const, search: "", nowMs: NOW };
    expect(
      filterCampaigns(list, { ...all, frame: "sent-month" }).map((c) => c.id),
    ).toEqual(["c4"]);
    expect(
      filterCampaigns(list, { ...all, status: "waiting" }).map((c) => c.id),
    ).toEqual(["cmp-0001-aaaaaaaa"]);
    expect(
      filterCampaigns(list, { ...all, search: "  PAYDAY " }).map((c) => c.id),
    ).toEqual(["c2"]);
    expect(
      filterCampaigns(list, { ...all, search: "c3" }).map((c) => c.id),
    ).toEqual(["c3"]);
  });

  it("says by what, to whom, and what members read, English first", () => {
    expect(channelWords(undefined)).toBe("Push");
    expect(channelWords([])).toBe("Push");
    expect(channelWords(["push", "email", "inbox"])).toBe(
      "Push · Email · In-app",
    );
    expect(audienceWords({ markets: ["TH"] }, "TH")).toBe(
      "Every member in Thailand",
    );
    expect(
      audienceWords(
        { countries: ["TH", "VN"], membership_tiers: ["gogopass"] },
        "TH",
      ),
    ).toBe("Thailand, Vietnam · gogopass");
    expect(
      readableCopies(
        campaign({
          copy: {
            vi: { title: "Xin chào", body: "Tuần hoàn tiền" },
            en: { title: "Hi", body: "There", cta_label: "Shop now" },
          },
        }),
      ).map((copy) => [copy.code, copy.language, copy.button]),
    ).toEqual([
      ["en", "English", "Shop now"],
      ["vi", "Vietnamese", null],
    ]);
  });

  it("builds the body the API takes: a draft keeps no date, Send for approval keeps the Bangkok time and the count", () => {
    const draft: CampaignDraft = {
      ...EMPTY_CAMPAIGN_DRAFT,
      name: " Payday push ",
      title: { en: "Payday", th: "วันเงินเดือน", vi: "" },
      message: { en: "Ready", th: "เงินคืนพร้อมแล้ว", vi: "" },
      countries: ["th"],
      tiers: [" gogopass "],
      path: " /wallet ",
      sendAt: "2026-11-20T10:00",
    };
    expect(campaignInput(draft, { schedule: false })).toEqual({
      name: "Payday push",
      copy: {
        en: { title: "Payday", body: "Ready" },
        th: { title: "วันเงินเดือน", body: "เงินคืนพร้อมแล้ว" },
      },
      audience: { countries: ["TH"], membership_tiers: ["gogopass"] },
      channels: ["push"],
      path: "/wallet",
      scheduled_at: null,
    });
    expect(campaignInput(draft, { schedule: true, count: 1420 })).toMatchObject(
      {
        scheduled_at: "2026-11-20T03:00:00.000Z",
        expected_recipient_count: 1420,
      },
    );
  });

  it("keeps an edited campaign's in-app fields it does not draw, and never drops In-app", () => {
    const inApp = campaign({
      channels: ["push", "inbox"],
      category: "service",
      expires_at: "2026-12-01T00:00:00.000Z",
      path: "/brand",
      copy: {
        en: {
          title: "Up to 5% back",
          body: "This week",
          cta_label: "Shop now",
        },
      },
      status: "scheduled",
      scheduled_at: "2026-11-20T03:00:00.000Z",
    });
    const draft = draftOf(inApp);
    expect(draft.sendAt).toBe("2026-11-20T10:00");
    expect(campaignInput(draft, { schedule: false })).toMatchObject({
      channels: ["push", "inbox"],
      category: "service",
      expires_at: "2026-12-01T00:00:00.000Z",
      copy: {
        en: {
          title: "Up to 5% back",
          body: "This week",
          cta_label: "Shop now",
        },
      },
    });
    expect(
      campaignInput(
        { ...BASE, channels: { push: false, email: false, inbox: true } },
        { schedule: false },
      ),
    ).toMatchObject({ channels: ["inbox"], category: "service" });
  });

  it("names what still stops a save, a dated save included", () => {
    const at = (schedule: boolean, counted: boolean) => ({
      nowMs: NOW,
      schedule,
      counted,
    });
    expect(draftProblems(EMPTY_CAMPAIGN_DRAFT, at(false, false))).toEqual([
      "Give the campaign an internal name.",
      "Write the English title and message.",
    ]);
    expect(
      draftProblems(
        { ...BASE, title: { en: "T", th: "ไทย" } },
        at(false, false),
      ),
    ).toEqual(["Write both the Thai title and message, or leave both empty."]);
    expect(
      draftProblems(
        { ...BASE, channels: { push: false, email: false, inbox: false } },
        at(false, false),
      ),
    ).toEqual(["Pick at least one way to send it."]);
    // 11:00 in Bangkok is 04:00 UTC, an hour before NOW.
    expect(
      draftProblems({ ...BASE, sendAt: "2026-11-15T11:00" }, at(true, true)),
    ).toEqual(["Pick a send time after now."]);
    expect(
      draftProblems({ ...BASE, sendAt: "2026-02-30T10:00" }, at(true, true)),
    ).toEqual(["The send time is not a real date and time."]);
    expect(
      draftProblems({ ...BASE, sendAt: "2026-11-20T10:00" }, at(true, false)),
    ).toEqual([
      "Count who gets it first: the count is saved with the send time.",
    ]);
    expect(
      draftProblems({ ...BASE, sendAt: "2026-11-20T10:00" }, at(false, false)),
    ).toEqual([]);
  });

  it("keys a count to the market and the audience, in any order", () => {
    expect(audienceKey({ countries: ["TH", "VN"] }, "TH")).toBe(
      audienceKey({ countries: ["VN", "TH"], membership_tiers: [] }, "TH"),
    );
    expect(audienceKey({ countries: ["TH"] }, "TH")).not.toBe(
      audienceKey({ countries: ["TH"], membership_tiers: ["gogopass"] }, "TH"),
    );
    expect(audienceKey({}, "TH")).not.toBe(audienceKey({}, "VN"));
  });

  it("words each result and each question from the API's answer", () => {
    const named = { name: "Payday push" };
    expect(
      savedLine(campaign({ ...named, approval_required: false }), "draft"),
    ).toBe("You saved Payday push as a draft. Nothing was sent.");
    expect(savedLine(campaign(named), "approval")).toBe(
      "You sent Payday push for approval. A second admin must approve it before it goes.",
    );
    expect(
      savedLine(
        campaign({
          ...named,
          approval_required: false,
          status: "scheduled",
          scheduled_at: "2026-11-20T03:00:00.000Z",
        }),
        "approval",
      ),
    ).toBe(
      "You scheduled Payday push for 20/11/2026 · 10:00. This server does not ask a second admin to approve it, so it sends then.",
    );
    expect(
      savedLine(campaign({ ...named, approval_required: false }), "approval"),
    ).toBe(
      "You saved Payday push. This server does not ask a second admin to approve it; open it to send it.",
    );
    expect(approvedLine(campaign({ ...named, approved_by: "admin-a" }))).toBe(
      "You approved Payday push. It can now be sent.",
    );
    expect(
      approvedLine(
        campaign({
          ...named,
          status: "scheduled",
          scheduled_at: "2026-11-20T03:00:00.000Z",
          approved_by: "admin-a",
        }),
      ),
    ).toBe("You approved Payday push. It sends on 20/11/2026 · 10:00.");
    expect(sendDialog("Payday push", 1420)).toMatchObject({
      title: "Send Payday push now?",
      confirmLabel: "Send to 1,420 members",
      check: "I checked what members read and who gets it.",
    });
    expect(cancelDialog("Payday push", "sending").consequence).toBe(
      "It stops within the next batch. Members it already reached keep it.",
    );
    expect(
      scheduleDialog("Payday push", 1420, "2026-11-20T03:00:00.000Z")
        .consequence,
    ).toBe(
      "It will go to 1,420 members at 20/11/2026 · 10:00, Bangkok time. If the server does not ask a second admin to approve it, it sends then, without one. The message after saving says which. You can cancel it before it sends.",
    );
  });

  it("masks a member's address to its first letter and its domain, and shows Member emails to a Super Admin only", () => {
    expect(maskEmail("alice1@example.test")).toBe("a***@example.test");
    expect(maskEmail("x@example.test")).toBe("x***@example.test");
    expect(maskEmail("not-an-address")).toBe("Hidden address");
    expect(maskEmail("@example.test")).toBe("Hidden address");
    expect(maskEmail("alice1@")).toBe("Hidden address");
    expect(canSeeMemberEmails("superadmin")).toBe(true);
    expect(canSeeMemberEmails("super_admin")).toBe(true);
    for (const role of [
      "approver",
      "admin",
      "support",
      "editor",
      "viewer",
      undefined,
    ]) {
      expect(canSeeMemberEmails(role)).toBe(false);
    }
  });

  it("reads the send's two kill-switch 503s, sending switched off and the indexes not ready, as the server's answer: nothing was sent (#5265)", () => {
    for (const code of [
      "CAMPAIGN_SENDING_DISABLED",
      "CAMPAIGN_INDEXES_NOT_READY",
    ]) {
      expect(
        isWriteRefused({
          status: 503,
          data: { statusCode: 503, code, message: "Nothing was sent." },
        }),
      ).toBe(true);
    }
  });

  it("holds Send for a campaign sent by In-app only while the API says In-app is off (#5265)", () => {
    const inApp = campaign({ channels: ["push", "inbox"] });
    expect(inAppHoldsSend(inApp, false)).toBe(true);
    expect(inAppHoldsSend(campaign({ channels: ["inbox"] }), false)).toBe(true);
    expect(inAppHoldsSend(inApp, true)).toBe(false);
    expect(
      inAppHoldsSend(campaign({ channels: ["push", "email"] }), false),
    ).toBe(false);
    // No channels saved: the API sends it by push.
    const { channels: _none, ...noChannels } = campaign();
    void _none;
    expect(inAppHoldsSend(noChannels, false)).toBe(false);
  });

  it("reads a coded answer at any status, and any 4xx, as the server's answer; an uncoded 5xx, an edge page or no answer as no clear answer (#5265)", () => {
    const answer = (status: number, data: unknown) => ({ status, data });
    // The server's answer: nothing was written, and its words say why.
    expect(
      isWriteRefused(
        answer(503, {
          statusCode: 503,
          code: "CAMPAIGN_INBOX_DISABLED",
          message: "In-app updates are switched off on this environment.",
        }),
      ),
    ).toBe(true);
    expect(
      isWriteRefused(
        answer(409, {
          statusCode: 409,
          code: "CAMPAIGN_CHANGED",
          message: "This campaign changed. Reload it and try again.",
        }),
      ),
    ).toBe(true);
    expect(
      isWriteRefused(
        answer(400, {
          statusCode: 400,
          message: "property expected_updated_at should not exist",
        }),
      ),
    ).toBe(true);
    expect(isWriteRefused(answer(499, {}))).toBe(true);
    expect(isWriteRefused({ response: { status: 403, data: {} } })).toBe(true);
    // No clear answer: the write may have landed.
    expect(
      isWriteRefused(
        answer(500, { statusCode: 500, message: "Internal server error" }),
      ),
    ).toBe(false);
    expect(
      isWriteRefused(
        answer(503, {
          statusCode: 503,
          message: "Campaign indexes are not ready; the send was not started.",
        }),
      ),
    ).toBe(false);
    expect(
      isWriteRefused(
        answer(503, { statusCode: 503, code: "NOT_A_CAMPAIGN_CODE" }),
      ),
    ).toBe(false);
    expect(
      isWriteRefused(answer(502, "<html><body>502 Bad Gateway</body></html>")),
    ).toBe(false);
    expect(
      isWriteRefused(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ),
    ).toBe(false);
    expect(isWriteRefused(undefined)).toBe(false);
  });
});

describe("campaignsModel: the Promotional lock, an older API and an unclear save (#5265)", () => {
  const answer = (status: number, data: unknown) => ({ status, data });
  const OLDER_API = answer(400, {
    statusCode: 400,
    message: "property expected_updated_at should not exist",
  });
  const OLDER_API_WORDS =
    "The server is older than this page, so this send did not start. Try again after the update.";

  it("holds Send for a promotional campaign while the API says Promotional is locked, whatever its channels, as the API's send gate reads the category", () => {
    const promo = campaign({
      channels: ["push", "inbox"],
      category: "promotional",
    });
    expect(promoHoldsSend(promo, false)).toBe(true);
    expect(
      promoHoldsSend(
        campaign({ channels: ["push"], category: "promotional" }),
        false,
      ),
    ).toBe(true);
    expect(promoHoldsSend(promo, true)).toBe(false);
    expect(
      promoHoldsSend(
        campaign({ channels: ["push", "inbox"], category: "service" }),
        false,
      ),
    ).toBe(false);
    // No category saved: a push or email campaign, never held.
    expect(promoHoldsSend(campaign({ channels: ["push"] }), false)).toBe(false);
  });

  it("words an older API's 400 for the send's version in plain words, and keeps the server's words for any other refusal", () => {
    expect(writeRefusalWords("send", OLDER_API)).toBe(OLDER_API_WORDS);
    // Among other field errors, as Nest joins them.
    expect(
      writeRefusalWords(
        "send",
        answer(400, {
          statusCode: 400,
          message: [
            "expected_recipient_count must not be less than 0",
            "property expected_updated_at should not exist",
          ],
        }),
      ),
    ).toBe(OLDER_API_WORDS);
    // Any other 400 keeps its words.
    expect(
      writeRefusalWords(
        "send",
        answer(400, {
          statusCode: 400,
          message: "expected_recipient_count must be an integer number",
        }),
      ),
    ).toBe("expected_recipient_count must be an integer number");
    // The same words on another status are not the pipe's refusal.
    expect(
      writeRefusalWords(
        "send",
        answer(409, {
          statusCode: 409,
          message: "property expected_updated_at should not exist",
        }),
      ),
    ).toBe("property expected_updated_at should not exist");
    // Approve has carried the version since 18 Oct (c1c92403c), so every API
    // takes it there; a cancel sends no body. Their words stay as they came.
    expect(writeRefusalWords("approve", OLDER_API)).toBe(
      "property expected_updated_at should not exist",
    );
    expect(writeRefusalWords("cancel", OLDER_API)).toBe(
      "property expected_updated_at should not exist",
    );
    expect(
      writeRefusalWords(
        "send",
        answer(409, {
          statusCode: 409,
          code: "PROMO_UPDATES_LOCKED",
          message:
            "Promotional updates are locked until the legal review is complete.",
        }),
      ),
    ).toBe(
      "Promotional updates are locked until the legal review is complete.",
    );
  });

  it("says a save with no clear answer may have been saved, a new campaign perhaps twice", () => {
    expect(unconfirmedSaveLine("Payday push", true)).toBe(
      "We could not confirm the result, so Payday push may have been saved. The list is read again: check it for Payday push before you save again, or it may be saved twice.",
    );
    expect(unconfirmedSaveLine("Weekend shopping reminder", false)).toBe(
      "We could not confirm the result, so your changes to Weekend shopping reminder may have been saved. The list is read again: open it to check them before you save again.",
    );
  });
});
