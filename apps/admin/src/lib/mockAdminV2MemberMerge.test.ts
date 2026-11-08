/**
 * #4379 slice 4: the merge mock's behaviour. The compare sheet, the blocks
 * from the founder rules (including GoGoPass decision A), and a merge that
 * moves money once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION,
  ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_CONFIRM_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_DELETION_SCHEDULED_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
  ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE,
  ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES,
  ADMIN_V2_MEMBER_MERGE_MAX_PICTURES,
  ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PICTURE_TYPE_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION,
  ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
  ADMIN_V2_MEMBER_MERGE_SWITCH,
  ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
  adminV2MemberMergeAlreadyMessage,
  adminV2MemberMergeClosedLabel,
  adminV2MemberMergeFrozenMessage,
  adminV2MemberMergeGoGoPassOutcome,
  type AdminV2MemberLookupResponse,
  type AdminV2MemberMergePreviewResponse,
  type AdminV2MemberMergeResponse,
} from "@gogocash/contracts";
import { mockUsers } from "@/app/api/mock/data";
import { handleMockApiRequest } from "@/lib/mockApiCore";
import {
  __resetMockAdminV2MemberMergeForTest,
  tryMockAdminV2MemberMergeRequest,
} from "@/lib/mockAdminV2MemberMerge";

const ENVELOPE = ["message", "path", "statusCode", "timestamp"];
const ALICE_RENEWS_AT = "2027-01-15T00:00:00.000Z";

const call = (
  method: string,
  path: string,
  query: Record<string, string> = {},
  body?: unknown,
  role = "super_admin",
) =>
  tryMockAdminV2MemberMergeRequest({
    method,
    path: path.split("/"),
    searchParams: new URLSearchParams(query),
    body,
    role,
  });

const answer = (result: ReturnType<typeof call>) => {
  expect(result, "the mock owns this route").not.toBeNull();
  return result!;
};

const preview = (userId: string, otherUserId: string, role = "super_admin") => {
  const result = answer(
    call(
      "GET",
      "admin/member-merges/preview",
      { userId, otherUserId },
      undefined,
      role,
    ),
  );
  return result.body as AdminV2MemberMergePreviewResponse;
};

const mergeBody = (
  keptUserId: string,
  closedUserId: string,
  mergeId = "merge-1",
  extra: Record<string, unknown> = {},
) => ({
  keptUserId,
  closedUserId,
  reason: "One person signed up twice.",
  mergeId,
  confirmed: true,
  ...extra,
});

const merge = (body: unknown, role = "super_admin") => {
  const result = answer(call("POST", "admin/member-merges", {}, body, role));
  return result;
};

beforeEach(() => {
  __resetMockAdminV2MemberMergeForTest();
  vi.unstubAllEnvs();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("member merge preview (#4379)", () => {
  it("puts u1 and u4 side by side and marks the facts that match", () => {
    const sheet = preview("u1", "u4");
    expect(sheet.readAction).toBe(ADMIN_V2_MEMBER_MERGE_PREVIEW_ACTION);
    expect(sheet.blocked).toBeNull();
    expect(sheet.member.name).toBe("alice_smith_1");
    expect(sheet.member.walletBalance).toBe(1375.5);
    expect(sheet.member.gogopass).toMatchObject({
      entitlementId: ADMIN_V2_MEMBER_MERGE_ENTITLEMENT_ID,
      renews: true,
      renewsAt: ALICE_RENEWS_AT,
    });
    expect(sheet.other.name).toBe("diana_kim_4");
    expect(sheet.other.walletBalance).toBe(10.23);
    expect(sheet.other.pendingWithdrawals).toBe(1);
    expect(sheet.other.gogopass).toBeNull();
    expect(sheet.same).toContain("membership");
    expect(sheet.same).toContain("walletFrozen");
    expect(sheet.same).not.toContain("email");
    expect(sheet.same).not.toContain("walletBalance");
  });

  it("blocks a frozen wallet with who froze it and when", () => {
    const sheet = preview("u1", "u2");
    expect(sheet.blocked).toEqual({
      code: "wallet_frozen",
      message: adminV2MemberMergeFrozenMessage("bob_johnson_2"),
      userId: "u2",
    });
    expect(sheet.other.walletFrozenBy).toBe("krit.n");
    expect(sheet.other.walletFrozenAt).toBe("2026-10-11T04:00:00.000Z");
  });

  it("blocks the lookup fixture's frozen member the same way", () => {
    const sheet = preview(
      "665f0c0ffee00000000000a1",
      "665F0C0FFEE00000000000A2",
    );
    expect(sheet.other.userId).toBe("665f0c0ffee00000000000a2");
    expect(sheet.other.name).toBe("nok.p");
    expect(sheet.blocked?.code).toBe("wallet_frozen");
    expect(sheet.blocked?.message).toBe(
      adminV2MemberMergeFrozenMessage("nok.p"),
    );
  });

  it("blocks while both accounts still renew GoGoPass", () => {
    const sheet = preview("u1", "u5");
    expect(sheet.blocked).toEqual({
      code: "both_gogopass",
      message: ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
      userId: null,
    });
  });

  it("blocks a pair with an account outside Thailand (#4336, answer 1 A)", () => {
    expect(preview("u1", "u9").blocked).toEqual({
      code: "market_not_supported",
      message: ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
      userId: "u9",
    });
    expect(preview("u9", "u1").blocked).toEqual({
      code: "market_not_supported",
      message: ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
      userId: "u9",
    });
    // A frozen wallet comes first in the contract's order.
    expect(preview("u9", "u2").blocked?.code).toBe("wallet_frozen");
  });

  it("blocks while both accounts have a withdrawal in progress (#4336, answer 2 A)", () => {
    expect(preview("u4", "u10").blocked).toEqual({
      code: "withdrawal_in_progress",
      message: ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
      userId: null,
    });
    // One pending withdrawal is not a block: it moves with the account.
    expect(preview("u1", "u10").blocked).toBeNull();
    // Outside Thailand comes before the withdrawals in the contract's order.
    expect(preview("u9", "u10").blocked?.code).toBe("market_not_supported");
  });

  it("blocks an erased member and one waiting to be deleted", () => {
    expect(preview("u1", "u82").blocked).toMatchObject({
      code: "erased",
      message: ADMIN_V2_MEMBER_MERGE_ERASED_MESSAGE,
      userId: "u82",
    });
    expect(preview("u82", "u1").member.email).toBeNull();
    expect(preview("u1", "u3").blocked).toMatchObject({
      code: "deletion_scheduled",
      message: ADMIN_V2_MEMBER_MERGE_DELETION_SCHEDULED_MESSAGE,
      userId: "u3",
    });
  });

  it("refuses the same id, an unknown member, and a bad id", () => {
    const same = answer(
      call("GET", "admin/member-merges/preview", {
        userId: "u1",
        otherUserId: "u1",
      }),
    );
    expect(same.status).toBe(400);
    expect(same.body).toMatchObject({
      message: ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
    });
    const missing = answer(
      call("GET", "admin/member-merges/preview", {
        userId: "u1",
        otherUserId: "u551",
      }),
    );
    expect(missing.status).toBe(404);
    expect(missing.body).toMatchObject({
      message: ADMIN_V2_MEMBER_MERGE_NOT_FOUND_MESSAGE,
    });
    const bad = answer(
      call("GET", "admin/member-merges/preview", {
        userId: "nope",
        otherUserId: "u4",
      }),
    );
    expect(bad.status).toBe(400);
    expect(bad.body).toMatchObject({
      message: ADMIN_V2_MEMBER_MERGE_BAD_ID_MESSAGE,
      path: "/admin/member-merges/preview?userId=[redacted]&otherUserId=[redacted]",
    });
    expect(Object.keys(bad.body as object).sort()).toEqual(ENVELOPE);
  });

  it.each(["admin", "editor", "viewer", "accountant"])(
    "refuses a %s",
    (role) => {
      const result = answer(
        call(
          "GET",
          "admin/member-merges/preview",
          { userId: "u1", otherUserId: "u4" },
          undefined,
          role,
        ),
      );
      expect(result.status).toBe(403);
      expect(result.body).toMatchObject({
        message: ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
      });
    },
  );

  it("does not own an unrelated route", () => {
    expect(call("GET", "admin/members/u1/sign-ins")).toBeNull();
  });
});

describe("member merge write (#4379)", () => {
  it("adds the balances cut, not rounded, and moves u4 into u1 once", () => {
    const first = merge(mergeBody("u1", "u4"));
    expect(first.status).toBe(201);
    const body = first.body as AdminV2MemberMergeResponse;
    expect(body.duplicate).toBe(false);
    expect(body.moved.walletBalance).toBe(1385.73);
    expect(body.moved.conversions).toBe(5);
    expect(body.moved.friendsInvited).toBe(5);
    expect(body.moved.pendingWithdrawals).toBe(1);
    expect(body.moved.questPoints).toBe(135);
    expect(body.moved.payoutMethods).toBe(2);
    expect(body.moved.gogopass).toBe("kept");
    expect(body.moved.signInMethods).toEqual([
      "email",
      "phone",
      "line",
      "google",
    ]);
    expect(body.closedLabel).toBe(
      adminV2MemberMergeClosedLabel("alice_smith_1"),
    );
    expect(body.activityAction).toBe(ADMIN_V2_MEMBER_MERGE_ACTIVITY_ACTION);
    expect(body.mergedBy).toBe("Super Admin");
    expect(body.keptName).toBe("alice_smith_1");

    const again = merge(mergeBody("u1", "u4"));
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ duplicate: true, mergeId: "merge-1" });
    expect((again.body as AdminV2MemberMergeResponse).moved.walletBalance).toBe(
      1385.73,
    );

    const after = preview("u1", "u4");
    expect(after.member.walletBalance).toBe(1385.73);
    expect(after.member.creditScore).toBe(200);
    expect(after.member.email).toBe("alice.merge@example.com");
    expect(after.other.walletBalance).toBe(0);
    expect(after.other.mergedInto).toEqual({
      userId: "u1",
      name: "alice_smith_1",
    });
    expect(after.blocked).toMatchObject({
      code: "already_merged",
      message: adminV2MemberMergeAlreadyMessage("alice_smith_1"),
      userId: "u4",
    });
  });

  it("moves a renewing pass onto the account that has none, and does not add cancelled days", () => {
    const moved = merge(mergeBody("u4", "u1", "merge-pass"));
    expect(moved.status).toBe(201);
    expect((moved.body as AdminV2MemberMergeResponse).moved.gogopass).toBe(
      "moved",
    );
    expect(preview("u4", "u6").member.gogopass?.renewsAt).toBe(ALICE_RENEWS_AT);

    __resetMockAdminV2MemberMergeForTest();
    const kept = merge(mergeBody("u1", "u6", "merge-cancel"));
    expect((kept.body as AdminV2MemberMergeResponse).moved.gogopass).toBe(
      "kept",
    );
    expect(preview("u1", "u4").member.gogopass?.renewsAt).toBe(ALICE_RENEWS_AT);

    __resetMockAdminV2MemberMergeForTest();
    const dropped = merge(mergeBody("u4", "u6", "merge-drop"));
    expect((dropped.body as AdminV2MemberMergeResponse).moved.gogopass).toBe(
      "none",
    );
    expect(preview("u4", "u1").member.gogopass).toBeNull();

    __resetMockAdminV2MemberMergeForTest();
    const replaced = merge(mergeBody("u6", "u1", "merge-replace"));
    expect((replaced.body as AdminV2MemberMergeResponse).moved.gogopass).toBe(
      "moved",
    );
    expect(preview("u6", "u4").member.gogopass).toMatchObject({
      renews: true,
      renewsAt: ALICE_RENEWS_AT,
    });
    expect(
      adminV2MemberMergeGoGoPassOutcome(null, {
        entitlementId: "gogopass",
        active: true,
        renews: false,
        renewsAt: "2026-12-01T00:00:00.000Z",
        store: null,
      }),
    ).toBe("none");
  });

  it("refuses a frozen wallet, both passes, and a reused merge id at write time", () => {
    expect(merge(mergeBody("u1", "u2")).body).toMatchObject({
      statusCode: 409,
      message: adminV2MemberMergeFrozenMessage("bob_johnson_2"),
    });
    expect(preview("u1", "u2").member.walletBalance).toBe(1375.5);

    expect(merge(mergeBody("u1", "u5")).body).toMatchObject({
      statusCode: 409,
      message: ADMIN_V2_MEMBER_MERGE_BOTH_PASS_MESSAGE,
    });

    merge(mergeBody("u1", "u4", "merge-key"));
    const reused = merge(mergeBody("u4", "u6", "merge-key"));
    expect(reused.status).toBe(409);
    expect(reused.body).toMatchObject({
      message: ADMIN_V2_MEMBER_MERGE_KEY_REUSE_MESSAGE,
      // The API's code too (#5710 round 2): the kit reads an earlier try.
      code: ADMIN_V2_MEMBER_MERGE_KEY_REUSE_CODE,
    });
    expect(preview("u6", "u1").member.walletBalance).toBe(5);
  });

  it("refuses a Vietnam account and a second withdrawal in progress at write time, moving nothing", () => {
    const abroad = merge(mergeBody("u1", "u9", "merge-abroad"));
    expect(abroad.status).toBe(409);
    expect(abroad.body).toMatchObject({
      statusCode: 409,
      message: ADMIN_V2_MEMBER_MERGE_MARKET_MESSAGE,
    });
    const pending = merge(mergeBody("u4", "u10", "merge-pending"));
    expect(pending.status).toBe(409);
    expect(pending.body).toMatchObject({
      statusCode: 409,
      message: ADMIN_V2_MEMBER_MERGE_WITHDRAWAL_MESSAGE,
    });
    expect(Object.keys(pending.body as object).sort()).toEqual(ENVELOPE);
    const after = preview("u4", "u10");
    expect(after.member.walletBalance).toBe(10.23);
    expect(after.other.walletBalance).toBe(40);
    expect(after.other.mergedInto).toBeNull();
    expect(preview("u1", "u9").other.walletBalance).toBe(12);
  });

  it("refuses a blank reason, an unticked confirm, a bad picture, and the same account", () => {
    expect(merge(mergeBody("u1", "u4", "m1", { reason: "  " })).status).toBe(
      400,
    );
    expect(
      merge(mergeBody("u1", "u4", "m2", { confirmed: false })).body,
    ).toMatchObject({ message: ADMIN_V2_MEMBER_MERGE_CONFIRM_MESSAGE });
    expect(
      merge(
        mergeBody("u1", "u4", "m3", {
          pictures: [
            {
              fileName: "slip.webp",
              contentType: "image/webp",
              dataBase64: "YQ==",
            },
          ],
        }),
      ).body,
    ).toMatchObject({ message: ADMIN_V2_MEMBER_MERGE_PICTURE_TYPE_MESSAGE });
    expect(merge(mergeBody("u1", "u1")).body).toMatchObject({
      message: ADMIN_V2_MEMBER_MERGE_SAME_ACCOUNT_MESSAGE,
    });
    expect(preview("u1", "u4").member.walletBalance).toBe(1375.5);
  });

  it("keeps a JPG on the result and does not echo its bytes", () => {
    const result = merge(
      mergeBody("u1", "u4", "merge-pic", {
        pictures: [
          {
            fileName: " slip.png ",
            contentType: "image/png",
            dataBase64: "YQ==",
          },
        ],
      }),
    );
    expect(result.status).toBe(201);
    const body = result.body as AdminV2MemberMergeResponse;
    expect(body.pictures).toEqual([
      { fileName: "slip.png", contentType: "image/png" },
    ]);
    expect(JSON.stringify(body)).not.toContain("YQ==");
  });

  it("refuses a picture over the byte cap without echoing it", () => {
    const maxChars = 4 * Math.ceil(ADMIN_V2_MEMBER_MERGE_MAX_PICTURE_BYTES / 3);
    const result = merge(
      mergeBody("u1", "u4", "merge-big", {
        pictures: [
          {
            fileName: "big.png",
            contentType: "image/png",
            dataBase64: "A".repeat(maxChars + 4),
          },
        ],
      }),
    );
    expect(result.status).toBe(400);
    expect(JSON.stringify(result.body)).not.toContain("AAAA");
  });

  it("refuses more pictures than the cap", () => {
    const pictures = Array.from(
      { length: ADMIN_V2_MEMBER_MERGE_MAX_PICTURES + 1 },
      (_, i) => ({
        fileName: `p${i}.png`,
        contentType: "image/png",
        dataBase64: "YQ==",
      }),
    );
    expect(merge(mergeBody("u1", "u4", "merge-cap", { pictures })).status).toBe(
      400,
    );
  });

  it.each(["admin", "editor", "viewer", "accountant"])(
    "refuses a %s on the write",
    (role) => {
      const result = merge(mergeBody("u1", "u4"), role);
      expect(result.status).toBe(403);
      expect(result.body).toMatchObject({
        message: ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
      });
    },
  );
});

describe("member merge fixture switch (#4379)", () => {
  it("names the API switch and, with the mock off, moves nothing", () => {
    expect(ADMIN_V2_MEMBER_MERGE_SWITCH).toBe("MEMBER_MERGE_ENABLED");
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "member-merge:off");
    const sheet = preview("u1", "u4");
    expect(sheet.blocked).toMatchObject({
      code: "switched_off",
      message: ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
    });
    expect(sheet.member.walletBalance).toBe(1375.5);
    const refused = merge(mergeBody("u1", "u4"));
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      message: ADMIN_V2_MEMBER_MERGE_OFF_MESSAGE,
    });
    expect(preview("u1", "u4").member.walletBalance).toBe(1375.5);
  });

  it("answers empty, error, and refused from the fixture switch", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "member-merge-preview:empty");
    const sheet = preview("u1", "u4");
    expect(sheet.blocked).toBeNull();
    expect(sheet.member.walletBalance).toBe(0);
    expect(sheet.member.gogopass).toBeNull();
    expect(sheet.member.name).toBe("alice_smith_1");

    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "member-merge:error");
    const error = merge(mergeBody("u1", "u4"));
    expect(error.status).toBe(500);
    expect(error.body).toMatchObject({ message: "Internal server error" });

    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    const refused = answer(
      call("GET", "admin/member-merges/preview", {
        userId: "u1",
        otherUserId: "u4",
      }),
    );
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      message: ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
    });
  });
});

describe("member merge through the mock core (#4379)", () => {
  it("gives an editor the merge refusal, not the fail-closed admin permission", async () => {
    const result = await handleMockApiRequest({
      method: "POST",
      path: ["admin", "member-merges"],
      searchParams: new URLSearchParams(),
      body: mergeBody("u1", "u4"),
      role: "editor",
    });
    expect(result.status).toBe(403);
    expect(result.body).toMatchObject({
      message: ADMIN_V2_MEMBER_MERGE_FORBIDDEN_MESSAGE,
    });
    expect(JSON.stringify(result.body)).not.toContain("adminUsers:manage");
  });
});

describe("member merge names (D3, #3667)", () => {
  it("names every seeded member as the API does: the username, else the user ID; an erased account 'Deleted member'; never a full name or the email", () => {
    for (const user of mockUsers) {
      const sheet = preview(user._id, user._id === "u1" ? "u4" : "u1");
      const expected =
        sheet.member.deletion === "erased"
          ? "Deleted member"
          : user.username.trim() || user._id;
      expect(sheet.member.name, user._id).toBe(expected);
      expect(sheet.member.name, user._id).not.toBe(sheet.member.email);
    }
    expect(preview("u82", "u1").member.name).toBe("Deleted member");
  });

  it("names the member-lookup fixture's accounts as the lookup does, and the one with no username by its user ID", async () => {
    for (const id of [
      "665f0c0ffee00000000000a1",
      "665f0c0ffee00000000000a2",
      "665f0c0ffee00000000000a3",
    ]) {
      const found = await handleMockApiRequest({
        method: "GET",
        path: ["admin", "members", "lookup"],
        searchParams: new URLSearchParams({ q: id }),
        body: undefined,
        role: "super_admin",
      });
      const hit = (found.body as AdminV2MemberLookupResponse).member;
      expect(hit?.userId, id).toBe(id);
      expect(preview("u1", id).other.name, id).toBe(
        hit?.name.displayName ?? id,
      );
    }
    const nameless = preview("u1", "665f0c0ffee00000000000a3").other;
    expect(nameless.name).toBe("665f0c0ffee00000000000a3");
    expect(nameless.email).toBe("noname@example.com");
  });
});
