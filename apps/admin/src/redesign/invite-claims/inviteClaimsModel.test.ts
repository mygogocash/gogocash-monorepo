import { describe, expect, it } from "vitest";

import type { ReferralClaim } from "@/types/adminModules";

import {
  AMBER_AFTER_MS,
  answerLine,
  answerStatus,
  canDecideClaims,
  claimAge,
  claimCardTitle,
  claimFrames,
  decidedByWords,
  decisionBody,
  evidenceWords,
  inviterWord,
  isClaimTab,
  isRefusedDecision,
  leftListWords,
  namedBy,
  decisionRefusalWords,
} from "./inviteClaimsModel";

const NOW = Date.parse("2026-11-02T03:00:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const filedAgo = (ms: number) => new Date(NOW - ms).toISOString();

function claim(extra: Partial<ReferralClaim>): ReferralClaim {
  return {
    id: "66f1c2a9e4b07d3a1c5e9a01",
    claimantId: "",
    claimantName: "",
    inviterId: "66f1c2a9e4b07d3a1c5e8f20",
    inviterName: "somchai.j",
    namedBy: "",
    masked: "",
    evidence: "",
    referralCode: "",
    status: "pending",
    filedAt: null,
    decidedAt: null,
    decidedBy: null,
    decidedReason: null,
    ...extra,
  };
}

describe("inviteClaimsModel (#4236)", () => {
  it("a waiting claim's age turns amber only after 3 days", () => {
    expect(AMBER_AFTER_MS).toBe(3 * DAY);
    expect(claimAge(filedAgo(23 * HOUR), NOW)).toEqual({
      words: "Under a day",
      amber: false,
    });
    expect(claimAge(filedAgo(25 * HOUR), NOW)).toEqual({
      words: "1 day",
      amber: false,
    });
    expect(claimAge(filedAgo(3 * DAY), NOW)).toEqual({
      words: "3 days",
      amber: false,
    });
    expect(claimAge(filedAgo(3 * DAY + 60_000), NOW)).toEqual({
      words: "3 days",
      amber: true,
    });
    expect(claimAge(filedAgo(5 * DAY + 2 * HOUR), NOW)).toEqual({
      words: "5 days",
      amber: true,
    });
    expect(claimAge(new Date(NOW + HOUR).toISOString(), NOW)).toEqual({
      words: "Under a day",
      amber: false,
    });
    expect(claimAge(null, NOW)).toBeNull();
    expect(claimAge("not a date", NOW)).toBeNull();
  });

  it("says how the friend was named and how much to trust it", () => {
    expect(namedBy(claim({ namedBy: "user_id" }))).toEqual({
      how: "By User ID",
      trust: "Strong match",
    });
    expect(namedBy(claim({ namedBy: "phone" }))).toEqual({
      how: "By phone number",
      trust: "May be a guess",
    });
    expect(namedBy(claim({ namedBy: "email" }))).toEqual({
      how: "By email",
      trust: "May be a guess",
    });
    expect(namedBy(claim({ referralCode: "K7M2QX" }))).toEqual({
      how: "With code K7M2QX",
      trust: null,
    });
    expect(namedBy(claim({ evidence: "friend_named" }))).toEqual({
      how: "The friend named the inviter",
      trust: null,
    });
    expect(namedBy(claim({}))).toEqual({ how: "Not recorded", trust: null });
    expect(namedBy(claim({ namedBy: "toString" }))).toEqual({
      how: "Not recorded",
      trust: null,
    });
  });

  it("words the tracking evidence the server recorded", () => {
    expect(evidenceWords("route")).toBe(
      "Our invite tracking saw this friend arrive on this inviter's link before they signed up.",
    );
    expect(evidenceWords("inviter_reported")).toBe("Only the inviter's word.");
    expect(evidenceWords("friend_named")).toBeNull();
    expect(evidenceWords("")).toBeNull();
    expect(evidenceWords("hasOwnProperty")).toBeNull();
  });

  it("words every refusal the server answers as a status", () => {
    expect(decisionRefusalWords("already_referred", false)).toBe(
      "Not approved. This friend gained an inviter while the claim waited. Nothing was changed.",
    );
    expect(decisionRefusalWords("already_referred", true)).toBe(
      "Not approved. The account you found already has an inviter. Nothing was changed.",
    );
    expect(decisionRefusalWords("no_account", true)).toBe(
      "Not approved. There is no account with that User ID. Nothing was changed.",
    );
    expect(decisionRefusalWords("self_referral", true)).toBe(
      "Not approved. That account is the inviter's own. Nothing was changed.",
    );
    expect(decisionRefusalWords("referral_cycle", false)).toBe(
      "Not approved. This friend invited the inviter, directly or further up, so it would make a referral loop. Nothing was changed.",
    );
    expect(decisionRefusalWords("not_found", false)).toBe(
      "That claim no longer exists. Nothing was changed.",
    );
    expect(decisionRefusalWords("not_pending", false)).toBe(
      "Somebody else already settled this claim. Nothing was changed.",
    );
    expect(decisionRefusalWords("something_new", false)).toBe(
      "The claim was not settled. Nothing was changed.",
    );
    expect(decisionRefusalWords("constructor", false)).toBe(
      "The claim was not settled. Nothing was changed.",
    );
  });

  it("names the inviter in a sentence by username, else the user ID, else 'the member' (D3, #3667)", () => {
    expect(inviterWord(claim({ inviterName: " somchai.j " }))).toBe(
      "somchai.j",
    );
    expect(inviterWord(claim({ inviterName: "" }))).toBe(
      "66f1c2a9e4b07d3a1c5e8f20",
    );
    expect(inviterWord(claim({ inviterName: "  ", inviterId: " " }))).toBe(
      "the member",
    );
  });

  it("titles a claim's phone card by the inviter and the friend, so two claims by one inviter read apart (#5707 review round 1, L4)", () => {
    const found = { claimantId: "66f1c2a9e4b07d3a1c5e8f21" };
    expect(claimCardTitle(claim({ ...found, claimantName: "mali.t" }))).toBe(
      "Claim from somchai.j for mali.t",
    );
    // No username: the friend's user ID, as the friend column shows it.
    expect(claimCardTitle(claim(found))).toBe(
      "Claim from somchai.j for 66f1c2a9e4b07d3a1c5e8f21",
    );
    // No account found: the detail the inviter gave names the friend.
    expect(claimCardTitle(claim({ masked: " noknok••• " }))).toBe(
      "Claim from somchai.j for noknok•••, no account found",
    );
    expect(claimCardTitle(claim({ masked: "" }))).toBe(
      "Claim from somchai.j, no account found",
    );
  });

  it("words who decided", () => {
    expect(decidedByWords("auto")).toEqual({
      text: "Automatically, by the app",
      id: false,
    });
    expect(decidedByWords("66f1c2a9e4b07d3a1c5e7b01")).toEqual({
      text: "66f1c2a9e4b07d3a1c5e7b01",
      id: true,
    });
    expect(decidedByWords(" ops@example.com ")).toEqual({
      text: "ops@example.com",
      id: false,
    });
    expect(decidedByWords(null)).toEqual({ text: "Not recorded", id: false });
  });

  it("builds the decide body as the API reads it", () => {
    expect(
      decisionBody({
        approve: true,
        foundByHand: false,
        friendId: null,
        reason: "",
      }),
    ).toEqual({ approve: true });
    expect(
      decisionBody({
        approve: true,
        foundByHand: false,
        friendId: "665f0c0ffee00000000000a1",
        reason: "   ",
      }),
    ).toEqual({ approve: true });
    expect(
      decisionBody({
        approve: true,
        foundByHand: true,
        friendId: "665f0c0ffee00000000000a1",
        reason: " Checked with the inviter ",
      }),
    ).toEqual({
      approve: true,
      friend_id: "665f0c0ffee00000000000a1",
      reason: "Checked with the inviter",
    });
    expect(
      decisionBody({
        approve: false,
        foundByHand: true,
        friendId: "665f0c0ffee00000000000a1",
        reason: "No proof",
      }),
    ).toEqual({ approve: false, reason: "No proof" });
  });

  it("offers Approve and Reject only to the roles the API admits: Admin and Super Admin", () => {
    for (const role of ["admin", "approver", "super_admin", "superadmin"]) {
      expect(canDecideClaims(role)).toBe(true);
    }
    for (const role of [
      "viewer",
      "editor",
      "support",
      "accountant",
      "partner_ops",
      "",
      undefined,
      null,
      7,
    ]) {
      expect(canDecideClaims(role)).toBe(false);
    }
  });

  it("builds the three frames with each tab's total, and a dash while unknown", () => {
    const [waiting, approved, rejected] = claimFrames({
      pending: 3,
      approved: 1,
      rejected: undefined,
    });
    expect(waiting).toMatchObject({
      key: "pending",
      label: "Waiting",
      color: "blue",
      value: "3",
      unit: "claims",
      title: "Show waiting claims",
      pressedTitle: "Showing waiting claims",
    });
    expect(approved).toMatchObject({
      key: "approved",
      label: "Approved",
      color: "mint",
      value: "1",
      unit: "claim",
    });
    expect(rejected).toMatchObject({
      key: "rejected",
      label: "Rejected",
      color: "red",
      value: "—",
      unit: "claims",
    });
  });

  it("knows its three tabs", () => {
    expect(isClaimTab("pending")).toBe(true);
    expect(isClaimTab("approved")).toBe(true);
    expect(isClaimTab("rejected")).toBe(true);
    expect(isClaimTab("unmatched")).toBe(false);
    expect(isClaimTab("")).toBe(false);
  });
});

describe("inviteClaimsModel: a decision's answer (#5226)", () => {
  it("counts only the statuses the API refuses with as a refusal", () => {
    for (const status of [
      "no_account",
      "self_referral",
      "referral_cycle",
      "not_found",
      "not_pending",
      "already_referred",
    ]) {
      expect(isRefusedDecision(status)).toBe(true);
    }
    for (const status of ["", "approved", "settled", "pending", "NOT_FOUND"]) {
      expect(isRefusedDecision(status)).toBe(false);
    }
  });

  it("reads a 4xx as the API's answer, and anything else as no answer", () => {
    // The admin client rejects with the response itself.
    expect(answerStatus({ status: 400, data: { message: "bad" } })).toBe(400);
    expect(answerStatus({ status: 403, data: "<html>403</html>" })).toBe(403);
    expect(answerStatus({ status: 499 })).toBe(499);
    // A raw AxiosError carries the response.
    expect(answerStatus({ response: { status: 409 } })).toBe(409);
    // A 5xx, even in the API's own shape, an edge page or no status at all.
    expect(
      answerStatus({ status: 500, data: { statusCode: 500, message: "x" } }),
    ).toBeNull();
    expect(answerStatus({ response: { status: 500 } })).toBeNull();
    expect(answerStatus({ status: 502, data: "<html>502</html>" })).toBeNull();
    expect(answerStatus({ status: 504 })).toBeNull();
    expect(answerStatus({ status: 399 })).toBeNull();
    expect(answerStatus(new Error("Network Error"))).toBeNull();
    expect(answerStatus({ response: null })).toBeNull();
    expect(answerStatus({ status: "403" })).toBeNull();
    expect(answerStatus(null)).toBeNull();
    expect(answerStatus("403")).toBeNull();
  });

  it("says a list read closed the panel, naming the inviter", () => {
    expect(leftListWords("somchai.j")).toBe(
      "Claim from somchai.j is no longer on this page of the list, so its panel closed.",
    );
  });

  it("a page line for an answer names the inviter: what was settled, or a refusal's or failure's words, and nothing for no clear answer", () => {
    expect(
      answerLine("somchai.j", { kind: "settled", outcome: "approved" }),
    ).toEqual({
      text: "Claim from somchai.j: Approved. The inviter earns from this friend's next approved purchase.",
      refused: false,
    });
    expect(
      answerLine("somchai.j", { kind: "settled", outcome: "rejected" }),
    ).toEqual({
      text: "Claim from somchai.j: Rejected. The inviter reads Not found in the app.",
      refused: false,
    });
    expect(
      answerLine("somchai.j", {
        kind: "words",
        text: "Not saved. reason must not be empty",
      }),
    ).toEqual({
      text: "Claim from somchai.j: Not saved. reason must not be empty",
      refused: true,
    });
    expect(answerLine("somchai.j", { kind: "unknown" })).toBeNull();
  });
});
