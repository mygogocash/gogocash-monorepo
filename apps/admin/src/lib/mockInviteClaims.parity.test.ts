import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/axios/client", () => ({
  default: { get: vi.fn(), post: vi.fn() },
}));

import client from "@/lib/axios/client";
import {
  decideReferralClaim,
  getReferralClaims,
} from "@/lib/api/adminModulesApi";
import {
  inviteClaimsBoard,
  type InviteClaimWire,
} from "@/lib/mockInviteClaims";

/** The keys GET /admin/referral-claims sends for each row (referrals.service.ts). */
const SERVER_KEYS = [
  "claimant_id",
  "claimant_name",
  "decided_at",
  "decided_by",
  "decided_reason",
  "evidence",
  "filed_at",
  "id",
  "inviter_id",
  "inviter_name",
  "masked",
  "named_by",
  "referral_code",
  "status",
];

function expected(row: InviteClaimWire) {
  return {
    id: row.id,
    claimantId: row.claimant_id,
    claimantName: row.claimant_name,
    inviterId: row.inviter_id,
    inviterName: row.inviter_name,
    namedBy: row.named_by,
    masked: row.masked,
    evidence: row.evidence,
    referralCode: row.referral_code,
    status: row.status,
    filedAt: row.filed_at,
    decidedAt: row.decided_at,
    decidedBy: row.decided_by,
    decidedReason: row.decided_reason,
  };
}

const BOARD = inviteClaimsBoard(Date.parse("2026-11-02T03:00:00.000Z"));

/**
 * The board passes through the page's own client field for field, so no key
 * of the mock is misspelt or dropped on its way to the page.
 */
describe("mockInviteClaims: parity with the invite-claims client", () => {
  beforeEach(() => {
    vi.mocked(client.get).mockReset();
    vi.mocked(client.post).mockReset();
  });

  it("every board row carries exactly the server's keys", () => {
    for (const row of [
      ...BOARD.pending,
      ...BOARD.approved,
      ...BOARD.rejected,
    ]) {
      expect(Object.keys(row).sort()).toEqual(SERVER_KEYS);
    }
  });

  it("reads back field for field through getReferralClaims", async () => {
    for (const rows of [BOARD.pending, BOARD.approved, BOARD.rejected]) {
      vi.mocked(client.get).mockResolvedValue({
        data: { items: rows, total: rows.length },
      });
      await expect(getReferralClaims({ status: "pending" })).resolves.toEqual({
        items: rows.map(expected),
        total: rows.length,
      });
    }
  });

  it("reads a decision back as the API answers it", async () => {
    vi.mocked(client.post).mockResolvedValue({
      data: { settled: false, status: "already_referred" },
    });
    await expect(
      decideReferralClaim("66f1c2a9e4b07d3a1c5e9a01", { approve: true }),
    ).resolves.toEqual({ settled: false, status: "already_referred" });
  });
});
