import { beforeEach, describe, expect, it, vi } from "vitest";

const client = vi.hoisted(() => ({
  get: vi.fn(),
  post: vi.fn(),
  put: vi.fn(),
}));

vi.mock("@/lib/axios/client", () => ({ default: client }));

import {
  approveNotificationCampaign,
  fetchAdminNotificationCampaigns,
  previewNotificationCampaignAudience,
  readNotificationCampaignError,
  retractNotificationCampaign,
  sendNotificationCampaign,
} from "./notificationCampaignApi";

const CAMPAIGN = {
  id: "c1",
  name: "Songkran",
  status: "sent",
  copy: { en: { title: "Hi", body: "There" } },
  audience: {},
};

beforeEach(() => {
  vi.clearAllMocks();
  client.post.mockResolvedValue({ data: { campaign: CAMPAIGN } });
});

describe("fetchAdminNotificationCampaigns", () => {
  it("returns the campaigns with the API's in-app switches", async () => {
    client.get.mockResolvedValue({
      data: {
        campaigns: [CAMPAIGN],
        sending_enabled: true,
        inbox_enabled: true,
        promo_updates_enabled: false,
      },
    });
    await expect(fetchAdminNotificationCampaigns("VN")).resolves.toEqual({
      campaigns: [CAMPAIGN],
      sendingEnabled: true,
      inboxEnabled: true,
      promoUpdatesEnabled: false,
    });
    expect(client.get).toHaveBeenCalledWith(
      "/admin/notification-campaigns?market=VN",
    );
  });

  it("reads a missing or non-boolean switch as off (fail closed)", async () => {
    client.get.mockResolvedValue({
      data: { campaigns: "nope", sending_enabled: "1", inbox_enabled: "1" },
    });
    await expect(fetchAdminNotificationCampaigns()).resolves.toEqual({
      campaigns: [],
      sendingEnabled: false,
      inboxEnabled: false,
      promoUpdatesEnabled: false,
    });
  });
});

describe("previewNotificationCampaignAudience", () => {
  it("passes the category so promotional in-app reach follows consent", async () => {
    client.post.mockResolvedValue({ data: { recipient_count: 3 } });
    await previewNotificationCampaignAudience({}, "TH", {
      category: "promotional",
    });
    expect(client.post).toHaveBeenCalledWith(
      "/admin/notification-campaigns/preview",
      { audience: {}, list_emails: false, category: "promotional" },
    );
  });

  it("leaves the category out when there is none", async () => {
    client.post.mockResolvedValue({ data: { recipient_count: 3 } });
    await previewNotificationCampaignAudience({}, "TH", { listEmails: true });
    expect(client.post).toHaveBeenCalledWith(
      "/admin/notification-campaigns/preview",
      { audience: {}, list_emails: true },
    );
  });
});

describe("approve and retract", () => {
  it("pins the approval to the version the approver was shown", async () => {
    await expect(
      approveNotificationCampaign("c1", "2026-09-27T02:00:00.000Z", "VN"),
    ).resolves.toEqual(CAMPAIGN);
    expect(client.post).toHaveBeenCalledWith(
      "/admin/notification-campaigns/c1/approve?market=VN",
      { expected_updated_at: "2026-09-27T02:00:00.000Z" },
    );
  });

  it("sends no version pin when the row reported no version", async () => {
    await approveNotificationCampaign("c1", undefined, "TH");
    expect(client.post).toHaveBeenCalledWith(
      "/admin/notification-campaigns/c1/approve",
      {},
    );
  });

  it("retracts with the operator's reason", async () => {
    await retractNotificationCampaign("c1", "Wrong shop list", "TH");
    expect(client.post).toHaveBeenCalledWith(
      "/admin/notification-campaigns/c1/retract",
      { reason: "Wrong shop list" },
    );
  });

  it("encodes the campaign id into the path", async () => {
    await approveNotificationCampaign("a/b", "2026-09-27T02:00:00.000Z", "TH");
    expect(client.post).toHaveBeenCalledWith(
      "/admin/notification-campaigns/a%2Fb/approve",
      { expected_updated_at: "2026-09-27T02:00:00.000Z" },
    );
  });
});

describe("sendNotificationCampaign (#5265)", () => {
  it("sends the confirmed count and the version the sender was shown", async () => {
    await expect(
      sendNotificationCampaign("c1", 1420, "VN", "2026-09-27T02:00:00.000Z"),
    ).resolves.toEqual(CAMPAIGN);
    expect(client.post).toHaveBeenCalledWith(
      "/admin/notification-campaigns/c1/send?market=VN",
      {
        expected_recipient_count: 1420,
        expected_updated_at: "2026-09-27T02:00:00.000Z",
      },
    );
  });

  it("sends the count alone when there is no version, as the classic composer does", async () => {
    await sendNotificationCampaign("c1", 1420, "TH", undefined);
    expect(client.post).toHaveBeenCalledWith(
      "/admin/notification-campaigns/c1/send",
      { expected_recipient_count: 1420 },
    );
  });
});

describe("readNotificationCampaignError", () => {
  it("reads the response object the shared client rejects with", () => {
    expect(
      readNotificationCampaignError({
        status: 403,
        data: { code: "SELF_APPROVAL_FORBIDDEN" },
      }),
    ).toEqual({ status: 403, code: "SELF_APPROVAL_FORBIDDEN" });
  });

  it("reads a raw axios error", () => {
    expect(
      readNotificationCampaignError({
        response: { status: 409, data: { code: "CAMPAIGN_CHANGED" } },
      }),
    ).toEqual({ status: 409, code: "CAMPAIGN_CHANGED" });
  });

  it("ignores codes outside the contract", () => {
    expect(
      readNotificationCampaignError({
        status: 400,
        data: { code: "SOMETHING_ELSE" },
      }),
    ).toEqual({ status: 400, code: null });
    expect(readNotificationCampaignError(new Error("offline"))).toEqual({
      status: null,
      code: null,
    });
  });
});
