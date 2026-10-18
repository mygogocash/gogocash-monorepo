import { describe, expect, it } from "vitest";

import type { ReferralPointRecord } from "@mobile/api/referralTypes";
import {
  maskQuestFriend,
  questInvitePoints,
  questInviteShareLink,
  questRankNumber,
  questRoundFriends,
  questShareLink,
} from "@mobile/screens/guide/quest/questShareModel";

/*
 * GoGoQuest's share sheet (owner picked C and E, 2026-10-18): the invite as
 * `/i/<CODE>`, the quest as `/q/<id>` with the member's invite, this round's
 * invites as masked friends with their step, and an opt-in rank.
 */
const BASE = "https://app.gogocash.co";

describe("quest share links", () => {
  it("invite > given a code link > the short /i/<CODE> link", () => {
    expect(questInviteShareLink({ base: `${BASE}/`, inviteUrl: `${BASE}/?ref=ABC123` })).toBe(`${BASE}/i/ABC123`);
  });

  it("invite > given the legacy id link or the demo link > that link as it is (/i/ takes a code only)", () => {
    expect(questInviteShareLink({ base: BASE, inviteUrl: `${BASE}/?referral_id=64f0c0ffee0000000000abcd` })).toBe(
      `${BASE}/?referral_id=64f0c0ffee0000000000abcd`,
    );
    expect(questInviteShareLink({ base: BASE, inviteUrl: "https://gogocash.co/ref/mock-user-001" })).toBe("https://gogocash.co/ref/mock-user-001");
  });

  it("quest > given a quest id and a code > /q/<id>?ref=<code>", () => {
    expect(questShareLink({ base: BASE, inviteUrl: `${BASE}/?ref=ABC123`, questId: "q 1/2" })).toBe(`${BASE}/q/q%201%2F2?ref=ABC123`);
  });

  it("quest > given no live quest or no code > the Quest page, and the plain link when there is no invite", () => {
    expect(questShareLink({ base: BASE, inviteUrl: `${BASE}/?referral_id=64f0`, questId: null })).toBe(`${BASE}/quest?referral_id=64f0`);
    expect(questShareLink({ base: BASE, inviteUrl: "", questId: "q1" })).toBe(`${BASE}/q/q1`);
  });
});

describe("quest share figures", () => {
  it("invite points > given a friend_referral task > what it pays; none > null (no +N promised)", () => {
    expect(questInvitePoints([{ pointsValue: 30, taskType: "brand_purchase" }, { pointsValue: 50, taskType: "friend_referral" }])).toBe(50);
    expect(questInvitePoints([{ pointsValue: 30, taskType: "brand_purchase" }])).toBeNull();
    expect(questInvitePoints([{ pointsValue: 0, taskType: "friend_referral" }])).toBeNull();
  });

  it("rank > given 12th or #3 > the number; given - > null", () => {
    expect(questRankNumber("12th")).toBe("12");
    expect(questRankNumber("#3")).toBe("3");
    expect(questRankNumber("-")).toBeNull();
    expect(questRankNumber(undefined)).toBeNull();
  });
});

describe("this round's invites", () => {
  const round = { end: new Date(2026, 9, 31), start: new Date(2026, 9, 1) };
  const at = (day: number, hour = 12) => new Date(2026, 9, day, hour).toISOString();

  it("mask > given a username > its first letter only; given an id > its last four", () => {
    expect(maskQuestFriend({ _id: "64f0c0ffee0000000000abcd", username: "somchai" })).toBe("S***");
    expect(maskQuestFriend({ _id: "64f0c0ffee0000000000abcd" })).toBe("***abcd");
    expect(maskQuestFriend("64f0c0ffee0000000000abcd")).toBe("***abcd");
  });

  it("round > given invites before, during and after the round > only the round's, newest first, one row each", () => {
    const records: ReferralPointRecord[] = [
      { createdAt: at(1, 0), referral_id: { _id: "a1", username: "anna" }, type: "joined" },
      { createdAt: at(20), referral_id: { _id: "a1", username: "anna" }, has_shopped: true, type: "add" },
      { createdAt: at(10), referral_id: "b2b2", type: "joined" },
      { createdAt: new Date(2026, 8, 30, 23).toISOString(), referral_id: "old1", type: "joined" },
      { createdAt: new Date(2026, 10, 1, 0, 1).toISOString(), referral_id: "next", type: "joined" },
      { createdAt: at(31, 23), referral_id: { _id: "late", username: "lek" }, type: "joined" },
    ];
    expect(questRoundFriends(records, round)).toEqual([
      { key: "late", name: "L***", step: "joined" },
      { key: "a1", name: "A***", step: "shopped" },
      { key: "b2b2", name: "***b2b2", step: "joined" },
    ]);
  });

  it("round > given a reversed invite or a record with no friend > left out", () => {
    const records: ReferralPointRecord[] = [
      { createdAt: at(5), referral_id: "c3c3", type: "add" },
      { createdAt: at(6), referral_id: "c3c3", type: "remove" },
      { createdAt: at(7), referral_id: null, type: "add" },
      { createdAt: "not a date", referral_id: "d4d4", type: "joined" },
    ];
    expect(questRoundFriends(records, round)).toEqual([]);
  });
});
