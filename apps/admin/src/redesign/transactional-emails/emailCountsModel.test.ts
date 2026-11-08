import { describe, expect, it } from "vitest";
import type { AdminV2EmailCountRow } from "@gogocash/contracts";

import {
  cellWords,
  countTable,
  failureKindWord,
  windowWords,
} from "./emailCountsModel";

/** #5723 (email slice 2.3): the counts as the page draws them. */

const row = (
  ledger: "member" | "ops",
  event_key: string,
  channel: AdminV2EmailCountRow["channel"],
  extra: Partial<AdminV2EmailCountRow> = {},
): AdminV2EmailCountRow => ({
  ledger,
  event_key,
  channel,
  sent: 0,
  failed: 0,
  failed_by_kind: [],
  no_outcome: 0,
  last_sent_at: null,
  ...extra,
});

const EVENTS = [
  { key: "withdrawal.paid", label: "Withdrawal paid" },
  { key: "security.new_sign_in", label: "New sign-in" },
];

describe("countTable (#5723 slice 2.3)", () => {
  it("makes one row per message with a cell per channel the server sent, named by the catalog", () => {
    const { rows } = countTable(
      {
        rows: [
          row("member", "withdrawal.paid", "email", {
            sent: 3,
            failed: 1,
            failed_by_kind: [{ kind: "network", count: 1 }],
            no_outcome: 2,
            last_sent_at: "2026-11-05T05:00:00.000Z",
          }),
          row("member", "withdrawal.paid", "push", {
            sent: 1,
            last_sent_at: "2026-11-06T05:00:00.000Z",
          }),
          row("member", "withdrawal.paid", "in_app", {
            sent: 9,
            last_sent_at: "2026-11-07T05:00:00.000Z",
          }),
          row("member", "security.new_sign_in", "email"),
        ],
      },
      EVENTS,
    );
    expect(rows.map((r) => [r.id, r.title])).toEqual([
      ["member:withdrawal.paid", "Withdrawal paid"],
      ["member:security.new_sign_in", "New sign-in"],
    ]);
    expect(rows[0].cells.email).toEqual({
      sent: 3,
      failed: 1,
      failedByKind: [{ kind: "network", count: 1 }],
      noOutcome: 2,
      lastSentAt: "2026-11-05T05:00:00.000Z",
    });
    expect(rows[0].cells.line).toBeUndefined();
    // The newest send by email, push or LINE; the Activity row is not a send.
    expect(rows[0].lastSent).toEqual({
      at: "2026-11-06T05:00:00.000Z",
      channel: "push",
    });
    expect(rows[1].lastSent).toBeNull();
  });

  it("names an ops alert by its Alert routing title and leaves the quiet kinds off, counting them", () => {
    const table = countTable(
      {
        rows: [
          row("ops", "ops.withdrawal.requested", "email", { sent: 2 }),
          row("ops", "ops.daily.report", "email"),
          row("ops", "ops.fx.rate_fetch_failed", "email", { no_outcome: 1 }),
        ],
      },
      EVENTS,
    );
    expect(table.rows.map((r) => r.key)).toEqual([
      "ops.withdrawal.requested",
      "ops.fx.rate_fetch_failed",
    ]);
    // "Withdrawal requested" is also a member message: the prefix tells the
    // two rows apart.
    expect(table.rows[0].title).toBe("Ops alert: Withdrawal requested");
    expect(table.quietOpsKinds).toBe(1);
  });

  it("keeps a member message with nothing sent: zero is a real answer", () => {
    const table = countTable(
      { rows: [row("member", "withdrawal.paid", "email")] },
      EVENTS,
    );
    expect(table.rows).toHaveLength(1);
    expect(table.rows[0].cells.email?.sent).toBe(0);
  });

  it("falls back to the key for a message the catalog does not name, and skips an unknown ledger or channel", () => {
    const table = countTable(
      {
        rows: [
          row("member", "brand.new", "email", { sent: 1 }),
          {
            ...row("member", "withdrawal.paid", "email"),
            channel: "fax",
          } as never,
          {
            ...row("member", "withdrawal.paid", "email"),
            ledger: "x",
          } as never,
        ],
      },
      EVENTS,
    );
    expect(table.rows.map((r) => [r.key, r.title])).toEqual([
      ["brand.new", "brand.new"],
    ]);
  });

  it("reads a row with missing or broken fields as zero, never NaN", () => {
    const table = countTable(
      {
        rows: [
          {
            ledger: "member",
            event_key: "withdrawal.paid",
            channel: "email",
            sent: "3",
            failed_by_kind: [{ kind: "network" }, null],
            last_sent_at: "not a date",
          } as never,
        ],
      },
      EVENTS,
    );
    expect(table.rows[0].cells.email).toEqual({
      sent: 0,
      failed: 0,
      failedByKind: [],
      noOutcome: 0,
      lastSentAt: null,
    });
    expect(countTable(undefined, EVENTS)).toEqual({
      rows: [],
      quietOpsKinds: 0,
    });
  });
});

describe("cellWords (#5723 slice 2.3)", () => {
  it("says sent, failed with each reason, and no outcome yet", () => {
    expect(
      cellWords({
        sent: 1290,
        failed: 3,
        failedByKind: [
          { kind: "rate_limited", count: 2 },
          { kind: "unknown", count: 1 },
        ],
        noOutcome: 1,
        lastSentAt: null,
      }),
    ).toEqual({
      sent: "1,290 sent",
      failed: "3 failed: 2 rate limited, 1 reason not recorded",
      noOutcome: "1 with no outcome yet",
    });
  });

  it("leaves out failed and no outcome when there are none", () => {
    expect(
      cellWords({
        sent: 0,
        failed: 0,
        failedByKind: [],
        noOutcome: 0,
        lastSentAt: null,
      }),
    ).toEqual({ sent: "0 sent", failed: null, noOutcome: null });
  });

  it("words every provider error kind, and an unknown one by its own name", () => {
    expect(failureKindWord("quota_exceeded")).toBe("over the sending quota");
    expect(failureKindWord("network")).toBe("no answer from the provider");
    expect(failureKindWord("brand_new_kind")).toBe("brand new kind");
  });
});

describe("windowWords (#5723 slice 2.3)", () => {
  it("names the first day on the Bangkok clock, whatever the viewer's zone", () => {
    // Bangkok 00:00 on 9 Oct 2026 is 8 Oct, 17:00Z: Los Angeles and UTC still
    // read 8 Oct locally, and the page must say 9 Oct.
    expect(windowWords({ from: "2026-10-08T17:00:00.000Z" })).toBe(
      "The last 30 days: from 09/10/2026 to now, Bangkok time.",
    );
  });

  it("says the last 30 days without a date when the server sent none", () => {
    expect(windowWords(undefined)).toBe("The last 30 days, Bangkok time.");
    expect(windowWords({ from: "nope" })).toBe(
      "The last 30 days, Bangkok time.",
    );
  });
});
