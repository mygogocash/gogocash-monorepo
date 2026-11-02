import { afterEach, describe, expect, it, vi } from "vitest";

import { handleMockApiRequest } from "@/lib/mockApiCore";
import {
  INVITE_CLAIMS_REFUSED_ID,
  INVITE_CLAIMS_UNMATCHED_ID,
  inviteClaimsBoard,
  tryMockInviteClaimsRequest,
} from "@/lib/mockInviteClaims";

const LIST = ["admin", "referral-claims"];
const NOW = Date.parse("2026-11-02T03:00:00.000Z");
const DAY_MS = 86_400_000;
const FORBIDDEN =
  "You don't have permission for this action. Ask an administrator if you need access.";

/** The list read as the page's client sends it (adminModulesApi.ts getReferralClaims). */
function list(params: Record<string, string> = {}, role = "viewer") {
  return {
    method: "GET",
    path: LIST,
    searchParams: new URLSearchParams(params),
    body: undefined,
    role,
  };
}

/** The decision as decideReferralClaim sends it. */
function decide(id: string, body: unknown, role = "super_admin") {
  return {
    method: "POST",
    path: [...LIST, id, "decide"],
    searchParams: new URLSearchParams(),
    body,
    role,
  };
}

type ListBody = {
  items: Array<{
    id: string;
    status: string;
    filed_at: string;
    claimant_name: string;
  }>;
  total: number;
};

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("mockInviteClaims (#4236)", () => {
  it("stays out of the way unless the switch names it, so the classic page keeps its mock", () => {
    expect(tryMockInviteClaimsRequest(list())).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "held-conversions:empty");
    expect(tryMockInviteClaimsRequest(list())).toBeNull();
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:board");
    expect(tryMockInviteClaimsRequest(list())).toBeNull();
    expect(
      tryMockInviteClaimsRequest(
        decide(INVITE_CLAIMS_REFUSED_ID, { approve: true }),
      ),
    ).toBeNull();
  });

  it("board: each tab oldest filed first, with its own total, cut to the page", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-claims:board");
    const waiting = tryMockInviteClaimsRequest(
      list({ status: "pending", page: "1", limit: "10" }),
    );
    expect(waiting?.status).toBe(200);
    const body = waiting?.body as ListBody;
    expect(body.total).toBe(3);
    expect(body.items.map((row) => row.status)).toEqual([
      "pending",
      "unmatched",
      "pending",
    ]);
    const filed = body.items.map((row) => Date.parse(row.filed_at));
    expect([...filed].sort((a, b) => a - b)).toEqual(filed);
    expect(
      (
        tryMockInviteClaimsRequest(list({ status: "approved" }))?.body as
          ListBody | undefined
      )?.total,
    ).toBe(2);
    expect(
      (
        tryMockInviteClaimsRequest(list({ status: "rejected" }))?.body as
          ListBody | undefined
      )?.total,
    ).toBe(1);
    const second = tryMockInviteClaimsRequest(
      list({ status: "pending", page: "2", limit: "1" }),
    )?.body as ListBody;
    expect(second.items.map((row) => row.id)).toEqual([
      INVITE_CLAIMS_UNMATCHED_ID,
    ]);
    expect(second.total).toBe(3);
  });

  it("board: the two older waiting claims are past 3 days and the newest is not", () => {
    const [oldest, unmatched, newest] = inviteClaimsBoard(NOW).pending;
    expect(NOW - Date.parse(oldest.filed_at)).toBeGreaterThan(3 * DAY_MS);
    expect(NOW - Date.parse(unmatched.filed_at)).toBeGreaterThan(3 * DAY_MS);
    expect(NOW - Date.parse(newest.filed_at)).toBeLessThan(3 * DAY_MS);
  });

  it("draws nothing waiting, could not load and the refusal in the API's envelope", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-claims:empty");
    expect(tryMockInviteClaimsRequest(list({ status: "approved" }))).toEqual({
      status: 200,
      body: { items: [], total: 0 },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-claims:error");
    expect(tryMockInviteClaimsRequest(list())).toEqual({
      status: 500,
      body: {
        statusCode: 500,
        message: "Internal server error",
        timestamp: expect.any(String),
        path: "/admin/referral-claims",
      },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused");
    expect(tryMockInviteClaimsRequest(list())).toEqual({
      status: 403,
      body: {
        statusCode: 403,
        message: FORBIDDEN,
        timestamp: expect.any(String),
        path: "/admin/referral-claims",
      },
    });
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "*:refused,invite-claims:board");
    expect(tryMockInviteClaimsRequest(list())?.status).toBe(200);
  });

  it("decides as settleReferralClaim answers", () => {
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-claims:board");
    const answer = (id: string, body: unknown) =>
      tryMockInviteClaimsRequest(decide(id, body))?.body;
    expect(answer(INVITE_CLAIMS_REFUSED_ID, { approve: true })).toEqual({
      settled: false,
      status: "already_referred",
    });
    expect(
      answer(INVITE_CLAIMS_REFUSED_ID, { approve: false, reason: "No proof" }),
    ).toEqual({ settled: true, status: "rejected" });
    expect(answer("66f1c2a9e4b07d3a1c5e9a03", { approve: true })).toEqual({
      settled: true,
      status: "approved",
    });
    expect(answer(INVITE_CLAIMS_UNMATCHED_ID, { approve: true })).toEqual({
      settled: false,
      status: "no_account",
    });
    expect(
      answer(INVITE_CLAIMS_UNMATCHED_ID, {
        approve: true,
        friend_id: "66f1c2a9e4b07d3a1c5e8f22",
      }),
    ).toEqual({ settled: false, status: "self_referral" });
    expect(
      answer(INVITE_CLAIMS_UNMATCHED_ID, {
        approve: true,
        friend_id: "665f0c0ffee00000000000a1",
      }),
    ).toEqual({ settled: true, status: "approved" });
    expect(answer("66f1c2a9e4b07d3a1c5e9a21", { approve: true })).toEqual({
      settled: false,
      status: "not_pending",
    });
    expect(answer("66f1c2a9e4b07d3a1c5e9aff", { approve: true })).toEqual({
      settled: false,
      status: "not_found",
    });
  });

  it("holds sample data only: 24-hex IDs and the masks the API stores", () => {
    const board = inviteClaimsBoard(NOW);
    for (const row of [
      ...board.pending,
      ...board.approved,
      ...board.rejected,
    ]) {
      expect(row.id).toMatch(/^[0-9a-f]{24}$/);
      expect(row.inviter_id).toMatch(/^[0-9a-f]{24}$/);
      if (row.claimant_id) expect(row.claimant_id).toMatch(/^[0-9a-f]{24}$/);
      if (row.named_by === "user_id") {
        expect(row.masked).toBe(`•••${row.claimant_id.slice(-4)}`);
      }
      if (row.named_by === "phone")
        expect(row.masked).toMatch(/^\d{3}•••\d{4}$/);
      if (row.named_by === "email")
        expect(row.masked).toMatch(/^[^@\s]{1,6}•••$/);
    }
  });

  it("is wired into handleMockApiRequest ahead of the classic invite-claims mock", async () => {
    const waiting = async () =>
      (await handleMockApiRequest(list({ status: "pending" })))
        .body as ListBody;
    // Unset: the classic mock's two waiting rows (mockAdminFeatures.ts).
    expect((await waiting()).items.map((row) => row.claimant_name)).toEqual([
      "Kittipong R.",
      "Siriporn W.",
    ]);
    vi.stubEnv("NEXT_PUBLIC_ADMIN_V2_MOCK", "invite-claims:board");
    const board = await waiting();
    expect(board.total).toBe(3);
    expect(board.items.map((row) => row.status)).toContain("unmatched");
    // A role the mock lets write reaches the module; any other role gets
    // mockApiCore's own refusal before any hook runs.
    expect(
      (
        await handleMockApiRequest(
          decide(INVITE_CLAIMS_REFUSED_ID, { approve: true }),
        )
      ).body,
    ).toEqual({ settled: false, status: "already_referred" });
    expect(
      (
        await handleMockApiRequest(
          decide(INVITE_CLAIMS_REFUSED_ID, { approve: true }, "viewer"),
        )
      ).status,
    ).toBe(403);
  });
});
