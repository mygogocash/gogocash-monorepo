import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import {
  resetMockCampaigns,
  tryMockCampaignsRequest,
} from "@/lib/mockCampaigns";
import {
  isWriteRefused,
  serverWords,
} from "@/redesign/campaigns/campaignsModel";

type Campaign = {
  id: string;
  name: string;
  status: string;
  approval_required?: boolean;
  approved_by?: string;
  created_by?: string;
  updated_by?: string;
  updated_at?: string;
  scheduled_at?: string | null;
};
type ListBody = {
  campaigns: Campaign[];
  sending_enabled?: boolean;
  inbox_enabled?: boolean;
  promo_updates_enabled?: boolean;
};
type Envelope = { statusCode: number; message: string; code?: string };
type CampaignBody = { campaign: Campaign };

const LIST = ["admin", "notification-campaigns"];
const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);

/**
 * The words the API's send answers a coded refusal with, read where the send
 * method throws them (#5265 round 2, L2): the constant named in the send's
 * one `campaignHttpError(<status>, '<code>', <CONSTANT>)` throw for that code,
 * then that constant's text. A new sentence, or a send that stops throwing
 * the constant, fails here instead of leaving the mock's copy behind.
 */
function apiSendWords(code: string, status: number): string {
  const service = readFileSync(
    resolve(
      REPO_ROOT,
      "apps/api/src/notification-campaign/notification-campaign.service.ts",
    ),
    "utf8",
  );
  const sends = [
    ...service.matchAll(/\n {2}async send\(\n[\s\S]*?\n {2}\}\n/g),
  ];
  expect(sends).toHaveLength(1);
  const throws = [
    ...sends[0]![0].matchAll(
      new RegExp(
        `throw campaignHttpError\\(\\n\\s+${status},\\n\\s+'${code}',\\n\\s+([A-Z_]+),\\n`,
        "g",
      ),
    ),
  ];
  expect(throws).toHaveLength(1);
  const constants = [
    ...service.matchAll(
      new RegExp(`\\nconst ${throws[0]![1]} =\\n {2}'([^']+)';\\n`, "g"),
    ),
  ];
  expect(constants).toHaveLength(1);
  return constants[0]![1]!;
}

/** The send's words for a campaign changed since the sender's screen read it. */
function apiSendChangedWords(): string {
  return apiSendWords("CAMPAIGN_CHANGED", 409);
}
/** RolesGuard's words (apps/api/src/admin/roles.guard.ts). */
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

function request(
  method: string,
  path: string[],
  role?: string,
  body?: unknown,
  params: Record<string, string> = {},
) {
  return {
    method,
    path,
    searchParams: new URLSearchParams(params),
    body,
    role,
  };
}

function mockState(state: string) {
  vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", `campaigns:${state}`);
}

function listOf(state: string): ListBody | undefined {
  mockState(state);
  return tryMockCampaignsRequest(request("GET", LIST, "super_admin"))?.body as
    ListBody | undefined;
}

beforeEach(() => {
  resetMockCampaigns();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mockCampaigns (#4239)", () => {
  it("stays out of the way unless the switch names it, so the classic page keeps its mock", () => {
    expect(
      tryMockCampaignsRequest(request("GET", LIST, "super_admin")),
    ).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "referral-program:board");
    expect(
      tryMockCampaignsRequest(request("GET", LIST, "super_admin")),
    ).toBeNull();
    mockState("board");
    expect(
      tryMockCampaignsRequest(
        request("GET", ["admin", "emails", "catalog"], "super_admin"),
      ),
    ).toBeNull();
  });

  it("board: seven Thai campaigns with the three switches, and none for another market", () => {
    const board = listOf("board");
    expect(board?.campaigns.map((c) => c.id)).toEqual([
      "cmp-0001-aaaaaaaa",
      "cmp-0002-bbbbbbbb",
      "cmp-0003-cccccccc",
      "cmp-0004-dddddddd",
      "cmp-0005-eeeeeeee",
      "cmp-0006-ffffffff",
      "cmp-0007-gggggggg",
    ]);
    expect(board?.sending_enabled).toBe(true);
    expect(board?.inbox_enabled).toBe(false);
    expect(board?.promo_updates_enabled).toBe(false);
    // The writer of the first is the other admin; of the second, the signed-in one (a1).
    expect(board?.campaigns[0]?.created_by).toBe("a2");
    expect(board?.campaigns[1]?.created_by).toBe("a1");
    // D5 (#4232): every campaign that can still send needs a second admin.
    // The sent and the cancelled push-only ones left draft before D5, so they
    // answer the earlier rule, as the API does.
    expect(board?.campaigns.map((c) => [c.id, c.approval_required])).toEqual([
      ["cmp-0001-aaaaaaaa", true],
      ["cmp-0002-bbbbbbbb", true],
      ["cmp-0003-cccccccc", true],
      ["cmp-0004-dddddddd", true],
      ["cmp-0005-eeeeeeee", false],
      ["cmp-0006-ffffffff", true],
      ["cmp-0007-gggggggg", false],
    ]);
    const vn = tryMockCampaignsRequest(
      request("GET", LIST, "super_admin", undefined, { market: "VN" }),
    );
    expect((vn?.body as ListBody | undefined)?.campaigns).toEqual([]);
  });

  it("off, empty and error: the switch off, no campaigns, a 500", () => {
    expect(listOf("off")?.sending_enabled).toBe(false);
    expect(listOf("empty")?.campaigns).toEqual([]);
    mockState("error");
    const failed = tryMockCampaignsRequest(request("GET", LIST, "super_admin"));
    expect(failed?.status).toBe(500);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:empty");
    expect(
      (
        tryMockCampaignsRequest(request("GET", LIST, "super_admin"))?.body as
          ListBody | undefined
      )?.campaigns,
    ).toEqual([]);
  });

  it("counts the number only, and never a member email", () => {
    mockState("board");
    const answer = tryMockCampaignsRequest(
      request("POST", [...LIST, "preview"], "editor", {
        audience: { membership_tiers: ["gogopass"] },
        list_emails: true,
      }),
    );
    expect(answer?.body).toEqual({
      recipient_count: 312,
      reachable_count: 62,
      email_reachable_count: 31,
      inbox_reachable_count: 312,
    });
  });

  it("approve refuses a role below Admin, the writer and the last editor in the API's words, and pins the version", () => {
    mockState("board");
    const approve = (id: string, role: string, body: unknown = {}) =>
      tryMockCampaignsRequest(
        request("POST", [...LIST, id, "approve"], role, body),
      );
    const editor = approve("cmp-0001-aaaaaaaa", "editor");
    expect(editor?.status).toBe(403);
    expect((editor?.body as Envelope | undefined)?.message).toBe(FORBIDDEN);
    const own = approve("cmp-0002-bbbbbbbb", "super_admin");
    expect(own?.status).toBe(403);
    expect((own?.body as Envelope | undefined)?.code).toBe(
      "SELF_APPROVAL_FORBIDDEN",
    );
    expect((own?.body as Envelope | undefined)?.message).toBe(
      "You wrote or last edited this campaign, so another admin must approve it.",
    );
    const stale = approve("cmp-0001-aaaaaaaa", "admin", {
      expected_updated_at: "2000-01-01T00:00:00.000Z",
    });
    expect(stale?.status).toBe(409);
    expect((stale?.body as Envelope | undefined)?.code).toBe(
      "CAMPAIGN_CHANGED",
    );
    const shown = listOf("board")?.campaigns[0]?.updated_at;
    const ok = approve("cmp-0001-aaaaaaaa", "admin", {
      expected_updated_at: shown,
    });
    expect(ok?.status).toBe(200);
    expect((ok?.body as CampaignBody | undefined)?.campaign.approved_by).toBe(
      "a1",
    );
  });

  it("send checks the switch, the approval and the confirmed count, in the API's words", () => {
    const send = (id: string, expected: number) =>
      tryMockCampaignsRequest(
        request("POST", [...LIST, id, "send"], "editor", {
          expected_recipient_count: expected,
        }),
      );
    mockState("off");
    const off = send("cmp-0006-ffffffff", 1420);
    expect(off?.status).toBe(503);
    // #5265: coded, in the API's words, so page 50 says nothing was sent.
    expect((off?.body as Envelope | undefined)?.code).toBe(
      "CAMPAIGN_SENDING_DISABLED",
    );
    expect((off?.body as Envelope | undefined)?.message).toBe(
      apiSendWords("CAMPAIGN_SENDING_DISABLED", 503),
    );
    expect(isWriteRefused({ status: off?.status, data: off?.body })).toBe(true);
    mockState("board");
    // D5 (#4232): an email-only campaign needs a second admin too.
    const unapproved = send("cmp-0006-ffffffff", 1420);
    expect(unapproved?.status).toBe(409);
    expect((unapproved?.body as Envelope | undefined)?.code).toBe(
      "APPROVAL_REQUIRED",
    );
    expect((unapproved?.body as Envelope | undefined)?.message).toBe(
      "A second admin must approve this campaign before it is sent.",
    );
    // The other admin wrote cmp-0003, so the signed-in admin may approve it.
    const approved = tryMockCampaignsRequest(
      request("POST", [...LIST, "cmp-0003-cccccccc", "approve"], "admin", {}),
    );
    expect(approved?.status).toBe(200);
    const drift = send("cmp-0003-cccccccc", 9);
    expect(drift?.status).toBe(409);
    expect((drift?.body as Envelope | undefined)?.message).toBe(
      "The audience now resolves to 1420 member(s), not the 9 you confirmed. Review the audience and try again.",
    );
    const sent = send("cmp-0003-cccccccc", 1420);
    expect((sent?.body as CampaignBody | undefined)?.campaign.status).toBe(
      "sending",
    );
  });

  it("send pins the version on the sender's screen, in the API's words (#5265)", () => {
    mockState("board");
    const send = (shown: string | undefined) =>
      tryMockCampaignsRequest(
        request("POST", [...LIST, "cmp-0003-cccccccc", "send"], "editor", {
          expected_recipient_count: 1420,
          expected_updated_at: shown,
        }),
      );
    // The other admin wrote cmp-0003, so the signed-in admin may approve it.
    const approved = tryMockCampaignsRequest(
      request("POST", [...LIST, "cmp-0003-cccccccc", "approve"], "admin", {}),
    );
    expect(approved?.status).toBe(200);
    const version = (approved?.body as CampaignBody | undefined)?.campaign
      .updated_at;
    const stale = send("2000-01-01T00:00:00.000Z");
    expect(stale?.status).toBe(409);
    expect((stale?.body as Envelope | undefined)?.code).toBe(
      "CAMPAIGN_CHANGED",
    );
    expect((stale?.body as Envelope | undefined)?.message).toBe(
      apiSendChangedWords(),
    );
    // Nothing was written: the campaign keeps its status and its version.
    const row = listOf("board")?.campaigns.find(
      (c) => c.id === "cmp-0003-cccccccc",
    );
    expect(row?.status).toBe("scheduled");
    expect(row?.updated_at).toBe(version);
    const sent = send(version);
    expect(sent?.status).toBe(200);
    expect((sent?.body as CampaignBody | undefined)?.campaign.status).toBe(
      "sending",
    );
  });

  it("send reads the body of the API's SendNotificationCampaignDto, and the version as approve does (#5265)", () => {
    const source = readFileSync(
      resolve(
        REPO_ROOT,
        "apps/api/src/notification-campaign/dto/notification-campaign.dto.ts",
      ),
      "utf8",
    );
    const blocks = [
      ...source.matchAll(
        /export class SendNotificationCampaignDto \{\n([\s\S]*?)\n\}/g,
      ),
    ];
    expect(blocks).toHaveLength(1);
    const block = blocks[0]![1]!;
    // The keys the global pipe lets through, and so the keys the mock reads.
    expect(
      [...block.matchAll(/^ {2}([a-z_]+)[!?]?: /gm)].map((m) => m[1]),
    ).toEqual(["expected_recipient_count", "expected_updated_at"]);
    expect(block).toContain(
      "  @IsOptional()\n  @IsISO8601({ strict: true })\n  expected_updated_at?: string;",
    );
  });

  it("send answers a campaign that is no longer sendable by its status before the switch, as the API does (#5265 review, L1)", () => {
    mockState("off");
    const sent = tryMockCampaignsRequest(
      request("POST", [...LIST, "cmp-0005-eeeeeeee", "send"], "editor", {
        expected_recipient_count: 1420,
      }),
    );
    expect(sent?.status).toBe(409);
    expect((sent?.body as Envelope | undefined)?.code).toBeUndefined();
    expect((sent?.body as Envelope | undefined)?.message).toBe(
      "This campaign is already sent.",
    );
  });

  it("send and approve compare the version as a time, as the API does (#5265 review, L6)", () => {
    mockState("board");
    // The other admin wrote cmp-0003, so the signed-in admin may approve it.
    const row = listOf("board")?.campaigns.find(
      (c) => c.id === "cmp-0003-cccccccc",
    );
    const stored = row?.updated_at as string;
    const sameInstant = (iso: string) =>
      new Date(Date.parse(iso) + 7 * 3_600_000)
        .toISOString()
        .replace("Z", "+07:00");
    const approveAt = (shown: string) =>
      tryMockCampaignsRequest(
        request("POST", [...LIST, "cmp-0003-cccccccc", "approve"], "admin", {
          expected_updated_at: shown,
        }),
      );
    expect(approveAt("not a time")?.status).toBe(409);
    const approved = approveAt(sameInstant(stored));
    expect(approved?.status).toBe(200);
    const version = (approved?.body as CampaignBody | undefined)?.campaign
      .updated_at as string;
    const sendAt = (shown: string) =>
      tryMockCampaignsRequest(
        request("POST", [...LIST, "cmp-0003-cccccccc", "send"], "editor", {
          expected_recipient_count: 1420,
          expected_updated_at: shown,
        }),
      );
    expect((sendAt("not a time")?.body as Envelope | undefined)?.code).toBe(
      "CAMPAIGN_CHANGED",
    );
    expect(sendAt(sameInstant(version))?.status).toBe(200);
  });

  it("send checks the version before its In-app and approval gates, as the API does (#5265)", () => {
    mockState("board");
    const send = (id: string, shown?: string) =>
      tryMockCampaignsRequest(
        request("POST", [...LIST, id, "send"], "editor", {
          expected_recipient_count: 1420,
          ...(shown === undefined ? {} : { expected_updated_at: shown }),
        }),
      );
    // Without a pin each row stops at its gate: In-app is off for
    // cmp-0001, and nobody approved cmp-0003.
    expect(
      (send("cmp-0001-aaaaaaaa")?.body as Envelope | undefined)?.code,
    ).toBe("CAMPAIGN_INBOX_DISABLED");
    expect(
      (send("cmp-0003-cccccccc")?.body as Envelope | undefined)?.code,
    ).toBe("APPROVAL_REQUIRED");
    // A stale pin is answered first.
    for (const id of ["cmp-0001-aaaaaaaa", "cmp-0003-cccccccc"]) {
      const stale = send(id, "2000-01-01T00:00:00.000Z");
      expect(stale?.status).toBe(409);
      expect((stale?.body as Envelope | undefined)?.code).toBe(
        "CAMPAIGN_CHANGED",
      );
    }
  });

  it("the board's In-app row, once approved, answers Send with the API's coded 503, which page 50 shows as the server's words (#5265 round 2, M1)", () => {
    mockState("board");
    // The other admin wrote cmp-0001 (push and In-app), so the signed-in admin may approve it.
    const approved = tryMockCampaignsRequest(
      request("POST", [...LIST, "cmp-0001-aaaaaaaa", "approve"], "admin", {}),
    );
    expect(approved?.status).toBe(200);
    const sent = tryMockCampaignsRequest(
      request("POST", [...LIST, "cmp-0001-aaaaaaaa", "send"], "editor", {
        expected_recipient_count: 1420,
        expected_updated_at: (approved?.body as CampaignBody | undefined)
          ?.campaign.updated_at,
      }),
    );
    expect(sent?.status).toBe(503);
    expect((sent?.body as Envelope | undefined)?.code).toBe(
      "CAMPAIGN_INBOX_DISABLED",
    );
    // What the shared client rejects with, as the campaign panel reads it.
    const rejected = { status: sent?.status, data: sent?.body };
    expect(isWriteRefused(rejected)).toBe(true);
    expect(serverWords(rejected)).toBe(
      (sent?.body as Envelope | undefined)?.message,
    );
  });

  it("send refuses a promotional campaign while Promotional is locked, with the API's code and words, after the In-app gate and before the approval (#5265)", () => {
    mockState("board");
    const service = readFileSync(
      resolve(
        REPO_ROOT,
        "apps/api/src/notification-campaign/notification-campaign.service.ts",
      ),
      "utf8",
    );
    const locked = [
      ...service.matchAll(
        /code: 'PROMO_UPDATES_LOCKED',\n\s+message:\n\s+'([^']+)',/g,
      ),
    ];
    expect(locked).toHaveLength(1);
    const create = (channels: string[]) =>
      (
        tryMockCampaignsRequest(
          request("POST", LIST, "editor", {
            name: "Payday deals",
            copy: { en: { title: "Payday", body: "Deals" } },
            audience: {},
            channels,
            category: "promotional",
            expires_at: "2030-01-08T03:00:00.000Z",
            scheduled_at: null,
          }),
        )?.body as CampaignBody | undefined
      )?.campaign.id ?? "";
    const send = (id: string) =>
      tryMockCampaignsRequest(
        request("POST", [...LIST, id, "send"], "editor", {
          expected_recipient_count: 1420,
        }),
      );
    // The list says Promotional is locked, so the send says so too.
    expect(listOf("board")?.promo_updates_enabled).toBe(false);
    // Push only: the lock answers before the missing approval.
    const pushOnly = send(create(["push"]));
    expect(pushOnly?.status).toBe(409);
    expect((pushOnly?.body as Envelope | undefined)?.code).toBe(
      "PROMO_UPDATES_LOCKED",
    );
    expect((pushOnly?.body as Envelope | undefined)?.message).toBe(
      locked[0]![1],
    );
    expect(
      isWriteRefused({ status: pushOnly?.status, data: pushOnly?.body }),
    ).toBe(true);
    // With In-app, the switched-off In-app answers first, as the API does.
    expect(
      (send(create(["push", "inbox"]))?.body as Envelope | undefined)?.code,
    ).toBe("CAMPAIGN_INBOX_DISABLED");
  });

  it("a save never sends; a dated save needs the count; an edit clears an approval", () => {
    mockState("board");
    const created = tryMockCampaignsRequest(
      request("POST", LIST, "editor", {
        name: "Payday push",
        copy: { en: { title: "Payday", body: "Ready" } },
        audience: {},
        channels: ["push"],
        scheduled_at: null,
      }),
    );
    expect((created?.body as CampaignBody | undefined)?.campaign).toMatchObject(
      {
        status: "draft",
        created_by: "a1",
        // D5 (#4232): a push-only campaign needs a second admin too.
        approval_required: true,
      },
    );
    const undated = tryMockCampaignsRequest(
      request("POST", LIST, "editor", {
        name: "Payday push",
        copy: { en: { title: "Payday", body: "Ready" } },
        audience: {},
        scheduled_at: "2030-01-01T03:00:00.000Z",
      }),
    );
    expect(undated?.status).toBe(400);
    tryMockCampaignsRequest(
      request("POST", [...LIST, "cmp-0001-aaaaaaaa", "approve"], "admin", {}),
    );
    const edited = tryMockCampaignsRequest(
      request("PUT", [...LIST, "cmp-0001-aaaaaaaa"], "editor", {
        name: "Songkran cashback week",
        copy: { en: { title: "Earn up to 12% back", body: "This week" } },
        audience: {},
        channels: ["push", "inbox"],
        category: "service",
        scheduled_at: null,
      }),
    );
    expect(
      (edited?.body as CampaignBody | undefined)?.campaign.approved_by,
    ).toBeUndefined();
    expect(
      (edited?.body as CampaignBody | undefined)?.campaign.updated_by,
    ).toBe("a1");
  });

  it("is wired into handleMockApiRequest ahead of the core's campaign handler", async () => {
    mockState("board");
    const answer = await handleMockApiRequest(
      request("GET", LIST, "super_admin"),
    );
    expect(answer.status).toBe(200);
    expect((answer.body as ListBody).sending_enabled).toBe(true);
    expect((answer.body as ListBody).campaigns).toHaveLength(7);
  });

  it("member emails: none in empty, a 500 in error, and the core's eight in board", async () => {
    const members = ["admin", "emails", "members"];
    const params = { page: "1", limit: "50" };
    mockState("empty");
    expect(
      (
        tryMockCampaignsRequest(
          request("GET", members, "super_admin", undefined, params),
        )?.body as { members: unknown[] } | undefined
      )?.members,
    ).toEqual([]);
    mockState("error");
    expect(
      tryMockCampaignsRequest(request("GET", members, "super_admin"))?.status,
    ).toBe(500);
    mockState("board");
    expect(
      tryMockCampaignsRequest(request("GET", members, "super_admin")),
    ).toBeNull();
    const core = await handleMockApiRequest(
      request("GET", members, "super_admin", undefined, params),
    );
    expect((core.body as { members: unknown[] }).members).toHaveLength(8);
  });
});

/**
 * The classic Notifications mock (mockApiCore), which answers whenever
 * NEXT_PUBLIC_ADMIN_V2_MOCK does not name `campaigns`. It checks the version
 * on the sender's screen as the API does (#5265): a stale one is refused
 * with 409 CAMPAIGN_CHANGED in the API's words, before the count and before
 * anything is written; a send without one keeps the count check alone.
 */
describe("the classic Notifications mock: Send checks the version (#5265)", () => {
  async function classic(method: string, path: string[], body?: unknown) {
    return handleMockApiRequest(request(method, path, "super_admin", body));
  }

  async function newCampaign(): Promise<{ id: string; updated_at: string }> {
    const created = await classic("POST", LIST, {
      name: "Payday push",
      copy: { en: { title: "Payday", body: "Ready" } },
      audience: {},
      channels: ["push"],
      scheduled_at: null,
    });
    expect(created.status).toBe(200);
    const campaign = (created.body as CampaignBody).campaign;
    expect(typeof campaign.updated_at).toBe("string");
    return { id: campaign.id, updated_at: campaign.updated_at as string };
  }

  async function count(): Promise<number> {
    const preview = await classic("POST", [...LIST, "preview"], {
      audience: {},
    });
    return (preview.body as { recipient_count: number }).recipient_count;
  }

  async function statusOf(id: string): Promise<string | undefined> {
    const read = await classic("GET", [...LIST, id]);
    return (read.body as CampaignBody).campaign.status;
  }

  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "");
  });

  it("refuses a stale version with 409 CAMPAIGN_CHANGED in the API's words, and sends nothing", async () => {
    const { id } = await newCampaign();
    const stale = await classic("POST", [...LIST, id, "send"], {
      expected_recipient_count: await count(),
      expected_updated_at: "2000-01-01T00:00:00.000Z",
    });
    expect(stale.status).toBe(409);
    expect((stale.body as Envelope).code).toBe("CAMPAIGN_CHANGED");
    expect((stale.body as Envelope).message).toBe(apiSendChangedWords());
    expect(await statusOf(id)).toBe("draft");
  });

  it("checks the version before the count, as the API does", async () => {
    const { id } = await newCampaign();
    const stale = await classic("POST", [...LIST, id, "send"], {
      expected_recipient_count: (await count()) + 1,
      expected_updated_at: "2000-01-01T00:00:00.000Z",
    });
    expect((stale.body as Envelope).code).toBe("CAMPAIGN_CHANGED");
    expect(await statusOf(id)).toBe("draft");
  });

  it("sends the version on screen", async () => {
    const { id, updated_at } = await newCampaign();
    const sent = await classic("POST", [...LIST, id, "send"], {
      expected_recipient_count: await count(),
      expected_updated_at: updated_at,
    });
    expect(sent.status).toBe(200);
    expect(["sending", "sent"]).toContain(
      (sent.body as CampaignBody).campaign.status,
    );
  });

  it("takes the same time written with an offset as the version on screen, as the API does (#5265 review, L6)", async () => {
    const { id, updated_at } = await newCampaign();
    const offset = new Date(Date.parse(updated_at) + 7 * 3_600_000)
      .toISOString()
      .replace("Z", "+07:00");
    const sent = await classic("POST", [...LIST, id, "send"], {
      expected_recipient_count: await count(),
      expected_updated_at: offset,
    });
    expect(sent.status).toBe(200);
  });

  it("without a version keeps the count check alone, as the API does", async () => {
    const { id } = await newCampaign();
    const drift = await classic("POST", [...LIST, id, "send"], {
      expected_recipient_count: (await count()) + 1,
    });
    expect(drift.status).toBe(409);
    expect((drift.body as Envelope).code).toBeUndefined();
    const sent = await classic("POST", [...LIST, id, "send"], {
      expected_recipient_count: await count(),
    });
    expect(sent.status).toBe(200);
  });
});
