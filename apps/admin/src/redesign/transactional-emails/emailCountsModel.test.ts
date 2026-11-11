import { describe, expect, it } from "vitest";
import {
  ADMIN_V2_EMAIL_SKIP_REASONS,
  type AdminV2EmailCountRow,
} from "@gogocash/contracts";

import {
  SKIP_REASONS,
  cellWords,
  countTable,
  failureKindWord,
  skipReasonWord,
  skipsNote,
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
      skippedByReason: [],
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
      skippedByReason: [],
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
        skippedByReason: [],
      }),
    ).toEqual({
      sent: "1,290 sent",
      failed: "3 failed: 2 rate limited, 1 reason not recorded",
      noOutcome: "1 with no outcome yet",
      skipped: null,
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
        skippedByReason: [],
      }),
    ).toEqual({
      sent: "0 sent",
      failed: null,
      noOutcome: null,
      skipped: null,
    });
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

/** #5813: skips by reason, from the server's skip counter. */
describe("skips by reason (#5813)", () => {
  it("words every reason the contract lists, and an unknown one by its own name", () => {
    expect(
      ADMIN_V2_EMAIL_SKIP_REASONS.map((reason) => skipReasonWord(reason)),
    ).toEqual([
      "opted out",
      "no verified email",
      "unknown member",
      "address marked undeliverable",
      "a repeat of a send",
      "not in the push rollout",
      "no LINE account linked",
      "channel switched off",
      "no ops mailbox set",
    ]);
    // A newer server may count a reason this page does not know yet.
    expect(skipReasonWord("brand_new_reason")).toBe("brand new reason");
  });

  it("draws the waiting preview from the same list, one capitalised phrase per reason, in the contract's order", () => {
    expect(SKIP_REASONS).toEqual([
      "Opted out",
      "No verified email",
      "Unknown member",
      "Address marked undeliverable",
      "A repeat of a send",
      "Not in the push rollout",
      "No LINE account linked",
      "Channel switched off",
      "No ops mailbox set",
    ]);
  });

  it("reads skipped_by_reason into each cell: zero, one or many, in the server's order", () => {
    const table = countTable(
      {
        rows: [
          row("member", "withdrawal.paid", "email", {
            skipped_by_reason: [
              { reason: "opted_out", count: 1204 },
              { reason: "duplicate", count: 4 },
            ],
          }),
          row("member", "withdrawal.paid", "push", { skipped_by_reason: [] }),
          row("member", "withdrawal.paid", "line"),
        ],
      },
      EVENTS,
    );
    const [only] = table.rows;
    expect(only.cells.email?.skippedByReason).toEqual([
      { reason: "opted_out", count: 1204 },
      { reason: "duplicate", count: 4 },
    ]);
    expect(only.cells.push?.skippedByReason).toEqual([]);
    // A server that does not count skips sends no field: absent is empty here,
    // and the page asks `skips_recorded` before it says anything about skips.
    expect(only.cells.line?.skippedByReason).toEqual([]);
  });

  it("reads broken skip entries as nothing: no reason, no count, a count that is not a positive number", () => {
    const table = countTable(
      {
        rows: [
          {
            ...row("member", "withdrawal.paid", "email"),
            skipped_by_reason: [
              { reason: "opted_out", count: 3 },
              { reason: "duplicate" },
              { count: 5 },
              { reason: "no_verified_email", count: -2 },
              { reason: "unknown_user", count: "7" },
              null,
              "opted_out",
            ],
          } as never,
          {
            ...row("member", "withdrawal.paid", "push"),
            skipped_by_reason: "lots",
          } as never,
        ],
      },
      EVENTS,
    );
    expect(table.rows[0].cells.email?.skippedByReason).toEqual([
      { reason: "opted_out", count: 3 },
    ]);
    expect(table.rows[0].cells.push?.skippedByReason).toEqual([]);
  });

  it("keeps an ops alert that sent nothing but has skips in the table: a skip is not quiet", () => {
    const table = countTable(
      {
        rows: [
          row("ops", "ops.daily.report", "email"),
          row("ops", "ops.fx.rate_fetch_failed", "email", {
            skipped_by_reason: [{ reason: "not_configured", count: 12 }],
          }),
        ],
      },
      EVENTS,
    );
    expect(table.rows.map((r) => r.key)).toEqual(["ops.fx.rate_fetch_failed"]);
    expect(table.quietOpsKinds).toBe(1);
  });

  it("says skipped with a total and each reason, most first as the server sends them", () => {
    expect(
      cellWords({
        sent: 5,
        failed: 0,
        failedByKind: [],
        noOutcome: 0,
        lastSentAt: null,
        skippedByReason: [
          { reason: "opted_out", count: 1204 },
          { reason: "no_verified_email", count: 46 },
          { reason: "duplicate", count: 4 },
        ],
      }).skipped,
    ).toBe(
      "1,254 skipped: 1,204 opted out, 46 no verified email, 4 a repeat of a send",
    );
    expect(
      cellWords({
        sent: 0,
        failed: 0,
        failedByKind: [],
        noOutcome: 0,
        lastSentAt: null,
        skippedByReason: [{ reason: "brand_new_reason" as never, count: 2 }],
      }).skipped,
    ).toBe("2 skipped: 2 brand new reason");
  });
});

describe("skipsNote (#5813)", () => {
  const window = {
    days: 30 as const,
    // Bangkok 00:00 on 9 Oct 2026.
    from: "2026-10-08T17:00:00.000Z",
    to: "2026-11-07T02:30:00.000Z",
    time_zone: "Asia/Bangkok" as const,
  };
  const note = (extra: Record<string, unknown>) =>
    skipsNote({ window, skips_recorded: true, ...extra } as never);

  it("says nothing while the server does not count skips: the waiting block speaks then", () => {
    expect(skipsNote({ window, skips_recorded: false })).toBeNull();
    expect(skipsNote(undefined)).toBeNull();
  });

  it("says no skip was counted when the counter is set up and has none in the window", () => {
    expect(note({ skips_since: null })).toBe(
      "No skipped sends have been counted in these 30 days.",
    );
  });

  it("says nothing when the first counted skip is on the window's first Bangkok day, or earlier", () => {
    expect(note({ skips_since: "2026-10-09" })).toBeNull();
    expect(note({ skips_since: "2026-10-01" })).toBeNull();
  });

  it("names the first counted day, on the Bangkok clock, when it is after the window's first day", () => {
    expect(note({ skips_since: "2026-11-02" })).toBe(
      "Skips counted since 02/11/2026, Bangkok time.",
    );
    // The day is the server's own Bangkok date, written as it is: no viewer
    // zone can move it.
    expect(note({ skips_since: "2026-12-31" })).toBe(
      "Skips counted since 31/12/2026, Bangkok time.",
    );
  });

  it("never claims that earlier days had no skips: it says since when skips are counted, nothing about before (#6111 review)", () => {
    // `skips_since` is the first day with a counted skip, not the day counting
    // began, so a day before it may have had skips that were not counted.
    for (const day of ["2026-11-02", "2026-12-31", "2026-10-10"]) {
      const line = note({ skips_since: day });
      expect(line).not.toBeNull();
      expect(line).not.toMatch(/earlier|before|none|no skips|had/i);
    }
  });

  it("says nothing it cannot back: no field (an older server), or a day that is not YYYY-MM-DD", () => {
    expect(note({})).toBeNull();
    expect(note({ skips_since: "11/02/2026" })).toBeNull();
    expect(note({ skips_since: 20261102 })).toBeNull();
  });

  it("still names the first counted day when the window's start is unreadable", () => {
    expect(
      skipsNote({
        window: { ...window, from: "not a date" },
        skips_recorded: true,
        skips_since: "2026-11-02",
      } as never),
    ).toBe("Skips counted since 02/11/2026, Bangkok time.");
  });
});
