import { describe, expect, it } from "vitest";

import type { AttributionRepairRecord } from "@/lib/api/referralRepairApi";
import type { Referral } from "@/types/adminModules";

import {
  friendLines,
  inviteLink,
  repairHistoryLines,
  repairPreviewLines,
} from "./memberReferrals";

// Clock times in the viewer's zone: the page shows local time (format.ts), so
// these read the same on a Bangkok laptop and on UTC CI.
const at = (y: number, m: number, d: number, h: number, min: number) =>
  new Date(y, m - 1, d, h, min).toISOString();

const friend = (patch: Partial<Referral>): Referral => ({
  id: "670a8b13c2d94e5f6a7b8c90",
  inviterId: "u1",
  inviterName: "somchai.p",
  friendId: "670a8b13c2d94e5f6a7b8c90",
  friendName: "Nicha Wongsa",
  createdAt: at(2026, 9, 12, 10, 0),
  conversions: 2,
  earned: 40,
  ...patch,
});

const record = (
  patch: Partial<AttributionRepairRecord>,
): AttributionRepairRecord => ({
  id: "r1",
  seq: 1,
  action: "set",
  friend_id: "u1",
  from_inviter: null,
  to_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
  actor_label: "nok.s",
  reason: "Ticket 4410 · wrong code given by support",
  occurred_at: at(2026, 9, 20, 16, 40),
  reverts: null,
  hash_ok: true,
  undone: false,
  ...patch,
});

describe("referrals (board 8A, owner, 25 Oct 2026)", () => {
  it("invite > the link shown without its scheme, copied in full", () => {
    const link = inviteLink("K7M2QX");
    expect(link?.full).toMatch(/^https?:\/\/.+\/\?ref=K7M2QX$/);
    expect(link?.shown).toBe(link?.full.replace(/^https?:\/\//, ""));
    expect(inviteLink("")).toBeNull();
  });

  it("friends > joined date, conversions out of the cap, earn in baht", () => {
    const [line, none] = friendLines(
      [friend({}), friend({ id: "f2", conversions: 0, earned: 0 })],
      5,
    );
    expect(line).toMatchObject({
      name: "Nicha Wongsa",
      friendId: "670a8b13c2d94e5f6a7b8c90",
      joined: "12/09/2026",
      conversions: "2",
      of: "of 5",
      atCap: false,
      earn: "40.00",
      earnMuted: false,
    });
    expect(none).toMatchObject({ earn: "0.00", earnMuted: true });
    expect(friendLines([friend({ conversions: 5 })], 5)[0]?.atCap).toBe(true);
    expect(friendLines([friend({})], 0)[0]?.of).toBe("no limit");
  });

  it("repair history > one row per repair, an undo folded into its status", () => {
    const lines = repairHistoryLines([
      record({}),
      record({
        id: "r2",
        seq: 2,
        action: "undo",
        from_inviter: "66e9a0b1c2d3e4f5a6b7c8d9",
        to_inviter: null,
        reason: "code belonged to another member",
        occurred_at: at(2026, 9, 21, 10, 0),
        reverts: "r1",
      }),
    ]);
    expect(lines).toEqual([
      {
        id: "r1",
        date: "20/09/2026",
        time: "16:40",
        change: "Nobody → 66e9a0b1c2d3e4f5a6b7c8d9",
        reason: "Ticket 4410 · wrong code given by support",
        status: { label: "Undone", tone: "neutral" },
        statusSub: "21/09/2026 · code belonged to another member",
        by: "nok.s",
        canUndo: false,
      },
    ]);
  });

  it("repair history > a repair still in place says so", () => {
    expect(repairHistoryLines([record({})])[0]).toMatchObject({
      status: { label: "In place", tone: "positive" },
      statusSub: "",
      canUndo: true,
    });
  });

  it("preview > who is recorded now, who would be, what was paid, what happens", () => {
    expect(
      repairPreviewLines({
        friend: { id: "u1", username: "somchai.p" },
        current_inviter: null,
        proposed_inviter: {
          id: "66e9a0b1c2d3e4f5a6b7c8d9",
          username: "Mali Thongdee",
        },
        credited: { count: 0, total: 0 },
        allowed: true,
        blocked: null,
        effects: {
          pays_now: 0,
          future_paying_conversions: 5,
          summary: [
            "Mali Thongdee becomes the recorded inviter.",
            "Nothing is paid now.",
          ],
        },
      }),
    ).toEqual({
      current: "Nobody",
      proposed: "Mali Thongdee · 66e9a0b1c2d3e4f5a6b7c8d9",
      credited: "0.00 THB",
      after: "Mali Thongdee becomes the recorded inviter. Nothing is paid now.",
      blocked: null,
    });
  });

  it("preview > a refusal is shown in the server's own words", () => {
    const lines = repairPreviewLines({
      friend: { id: "u1", username: "" },
      current_inviter: { id: "u9", username: "" },
      proposed_inviter: null,
      credited: { count: 1, total: 40 },
      allowed: false,
      blocked: {
        code: "inviter_already_recorded",
        message: "This member already has an inviter.",
      },
      effects: { pays_now: 0, future_paying_conversions: 0, summary: [] },
    });
    expect(lines).toMatchObject({
      current: "u9",
      proposed: "—",
      credited: "40.00 THB",
      blocked: "This member already has an inviter.",
    });
  });
});
