/**
 * Page 22 · Refresh from partner (#4207): the words and numbers the boards
 * draw from the server's preview and apply answers.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { describeRoleMatrix } from "@/redesign/testing/roleMatrix";

import { EMPTY_VALUE } from "../format";
import {
  FIXTURE_APPLY_DONE,
  FIXTURE_PREVIEW_CAPPED,
  FIXTURE_PREVIEW_NOTHING,
  FIXTURE_PREVIEW_OLDER_SERVER,
  FIXTURE_SUMMARY,
  apiFailure,
  noAnswer,
  serverAnswer,
} from "./refreshFixtures";
import {
  MAX_REREAD_IDS,
  applyFailure,
  applyOutcome,
  batchDoneWords,
  batchStoppedWords,
  changeRows,
  confirmConsequence,
  heldFoot,
  idsApplyFailure,
  idsConfirm,
  idsDoneWords,
  idsPreviewFailure,
  idsResultRows,
  monthOptions,
  monthWords,
  moneyWords,
  nothingWouldChange,
  parseConversionIds,
  previewCapWords,
  previewFrames,
  quietLine,
  reasonProblem,
  refreshGates,
  refusedAttempt,
  sameAsPartner,
  statusWords,
  switchOffReason,
  utcMonth,
} from "./refreshModel";

afterEach(() => {
  vi.restoreAllMocks();
});

/** Board 1B's words for FIXTURE_SUMMARY's 5 held rows (#5191 review M1). */
const HELD_5 =
  "5 held conversions go to our checks, which can release them with Involve Asia's status, so some can become approved. Their commission is not in this preview.";

describe("refreshModel: months (#4207)", () => {
  it("utcMonth > then the server's own month, in UTC", () => {
    // 1 Nov 06:00 in Bangkok is still 31 Oct in UTC; the server refuses a
    // month after its own, so the newest choice follows UTC.
    expect(utcMonth(new Date("2026-10-31T23:00:00.000Z"))).toBe("2026-10");
    expect(utcMonth(new Date("2026-11-01T00:00:00.000Z"))).toBe("2026-11");
  });

  it("utcMonth and monthOptions > never read the machine's local month, whatever its zone", () => {
    // Under TZ=UTC the local and UTC getters agree, so a zone test alone
    // cannot tell them apart. The local getters lie here instead.
    vi.spyOn(Date.prototype, "getMonth").mockReturnValue(0);
    vi.spyOn(Date.prototype, "getFullYear").mockReturnValue(1999);
    const now = new Date("2026-11-01T05:00:00.000Z");
    expect(utcMonth(now)).toBe("2026-11");
    const options = monthOptions(now);
    expect(options[0]).toEqual({ value: "2026-11", label: "November 2026" });
    expect(options[23]).toEqual({ value: "2024-12", label: "December 2024" });
  });

  it("monthOptions > then 24 months, newest first, named in words", () => {
    const options = monthOptions(new Date("2026-11-01T05:00:00.000Z"));
    expect(options).toHaveLength(24);
    expect(options[0]).toEqual({ value: "2026-11", label: "November 2026" });
    expect(options[1]).toEqual({ value: "2026-10", label: "October 2026" });
    expect(options[23]).toEqual({ value: "2024-12", label: "December 2024" });
  });

  it("monthWords > then the month in words; anything else as it came", () => {
    expect(monthWords("2026-10")).toBe("October 2026");
    expect(monthWords("2026-01")).toBe("January 2026");
    expect(monthWords("2026-13")).toBe("2026-13");
    expect(monthWords("")).toBe("");
  });
});

describe("refreshModel: the preview (#4207)", () => {
  it("previewFrames > then approved, other changes (rejected or newly found) and rows read", () => {
    expect(previewFrames(FIXTURE_SUMMARY)).toEqual({
      approved: 312,
      approvedMoney: "14,880.40 THB",
      approvedUnknown: 0,
      other: 53,
      takenBack: 0,
      read: 4417,
    });
  });

  it("previewFrames > given new rows that arrive approved > then they count once, as approved", () => {
    const summary = {
      ...FIXTURE_SUMMARY,
      new_rows: 5,
      transitions: {
        "pending→approved": { count: 10, payout_by_currency: { THB: "10" } },
      },
      newly_approved: { count: 12, payout_by_currency: { THB: "12" } },
    };
    // 12 approved = 10 moved + 2 new; the other 3 new rows are other changes.
    expect(previewFrames(summary)).toMatchObject({ approved: 12, other: 3 });
  });

  it("moneyWords > then each currency as the guide writes money, never summed", () => {
    expect(moneyWords({ THB: "14880.40" })).toBe("14,880.40 THB");
    expect(moneyWords({ THB: "1920", USD: "7.5" })).toBe(
      "1,920.00 THB · 7.50 USD",
    );
    expect(moneyWords({})).toBe("—");
    expect(moneyWords(undefined)).toBe("—");
  });

  it("moneyWords > given fractional satang > then cut to 2 decimals, never rounded (#3106 owner call 3)", () => {
    expect(moneyWords({ THB: "14880.405" })).toBe("14,880.40 THB");
    expect(moneyWords({ THB: "0.999" })).toBe("0.99 THB");
    expect(moneyWords({ THB: "1234.5678", USD: "7.129" })).toBe(
      "1,234.56 THB · 7.12 USD",
    );
    expect(moneyWords({ THB: "-12.349" })).toBe("-12.34 THB");
    // A cut to zero never prints "-0.00".
    expect(moneyWords({ THB: "-0.004" })).toBe("0.00 THB");
    expect(moneyWords({ THB: "not money" })).toBe("—");
  });

  it("previewFrames and the confirm sentence > given fractional satang > then the cut figure", () => {
    const summary = {
      ...FIXTURE_SUMMARY,
      transitions: {
        "pending→approved": {
          count: 312,
          payout_by_currency: { THB: "14880.405" },
        },
      },
      new_rows: 0,
      newly_approved: {
        count: 312,
        payout_by_currency: { THB: "14880.405" },
      },
    };
    expect(previewFrames(summary).approvedMoney).toBe("14,880.40 THB");
    expect(changeRows(summary)[0]?.money).toBe("14,880.40 THB");
    expect(confirmConsequence(summary)).toContain(
      "with 14,880.40 THB commission",
    );
  });

  it("confirmConsequence > never says members can withdraw at once: an approved row is withdrawable only once it is payable (#3107)", () => {
    const words = confirmConsequence(FIXTURE_SUMMARY);
    expect(words).toBe(
      `312 conversions become approved, with 14,880.40 THB commission; members can withdraw their share once it is payable. ${HELD_5} 53 other changes. Partner: Involve Asia. Statuses move forward only, and members see the change at once.`,
    );
    expect(words).not.toMatch(/withdraw[^.]*at once/);
  });

  it("changeRows > then one row per from > to change, then one row per status of the rows not stored yet, with its commission (#5211)", () => {
    expect(changeRows(FIXTURE_SUMMARY)).toEqual([
      {
        key: "pending→approved",
        from: "pending",
        to: "approved",
        count: 312,
        money: "14,880.40 THB",
      },
      {
        key: "pending→rejected",
        from: "pending",
        to: "rejected",
        count: 41,
        money: "1,920.00 THB",
      },
      // Board 1A: "New > Pending, 12, 588.20 THB". The server sends the
      // new rows by status with their commission: nothing waits on it.
      {
        key: "new:pending",
        from: "new",
        to: "pending",
        toNote: "Involve's status, before our checks",
        count: 12,
        money: "588.20 THB",
      },
    ]);
  });

  it("changeRows > given new rows in more than one status > then one row each, in the server's order, its commission cut and per currency (#5211)", () => {
    const summary = {
      ...FIXTURE_SUMMARY,
      transitions: {},
      new_rows: 12,
      new_rows_by_status: {
        approved: { count: 2, payout_by_currency: { THB: "40" } },
        pending: {
          count: 9,
          payout_by_currency: { THB: "548.205", USD: "7.129" },
        },
        rejected: { count: 1, payout_by_currency: {} },
      },
    };
    expect(changeRows(summary)).toEqual([
      {
        key: "new:approved",
        from: "new",
        to: "approved",
        toNote: "Involve's status, before our checks",
        count: 2,
        money: "40.00 THB",
      },
      {
        key: "new:pending",
        from: "new",
        to: "pending",
        toNote: "Involve's status, before our checks",
        count: 9,
        money: "548.20 THB · 7.12 USD",
      },
      // Rows that carry no amount: no money is drawn, never 0.
      {
        key: "new:rejected",
        from: "new",
        to: "rejected",
        toNote: "Involve's status, before our checks",
        count: 1,
        money: EMPTY_VALUE,
      },
    ]);
  });

  it("changeRows > given an older server that sends no new rows by status > then the new rows are one row, its commission waiting on the server (#5211)", () => {
    const rows = changeRows(FIXTURE_PREVIEW_OLDER_SERVER.summary);
    expect(rows.map((row) => row.key)).toEqual([
      "pending→approved",
      "pending→rejected",
      "new",
    ]);
    // A server before #5211 PR 3 gives no status or commission for new rows:
    // the page draws that part "Waiting on the server", never 0 or a guess.
    expect(rows[2]).toEqual({
      key: "new",
      from: "new",
      to: null,
      count: 12,
      money: null,
    });
  });

  it("changeRows > given statuses whose commission the server could not read > then the known amount and how many are not known, never 0 or a guess (#5211 round 2 review M1)", () => {
    const summary = {
      ...FIXTURE_SUMMARY,
      transitions: {},
      new_rows: 4,
      new_rows_by_status: {
        pending: {
          count: 3,
          payout_by_currency: { THB: "588.2" },
          payout_unknown: 2,
        },
        rejected: { count: 1, payout_by_currency: {}, payout_unknown: 1 },
      },
    };
    expect(changeRows(summary).map((row) => row.money)).toEqual([
      "588.20 THB; not known for 2",
      "Not known for 1",
    ]);
  });

  it("previewFrames and the confirm sentence > given approved conversions whose commission the server could not read > then they say how many, never a total that hides them (#5211 round 2 review M1)", () => {
    const summary = {
      ...FIXTURE_SUMMARY,
      newly_approved: {
        count: 312,
        payout_by_currency: { THB: "14880.40" },
        payout_unknown: 2,
      },
    };
    expect(previewFrames(summary)).toMatchObject({
      approvedMoney: "14,880.40 THB",
      approvedUnknown: 2,
    });
    expect(confirmConsequence(summary)).toContain(
      "312 conversions become approved, with 14,880.40 THB commission, not known for 2; members can withdraw their share once it is payable.",
    );
  });

  it("changeRows > given an older server with no new rows > then no New row at all (#5211 round 2 review L2)", () => {
    const rows = changeRows({
      ...FIXTURE_PREVIEW_OLDER_SERVER.summary,
      new_rows: 0,
    });
    expect(rows).toHaveLength(2);
    expect(rows.filter((row) => row.from === "new")).toEqual([]);
  });

  it("statusWords > given a status named like an object property > then its own words, never an empty pill (#5211 round 2 review L3)", () => {
    expect(statusWords("constructor")).toEqual({
      label: "Constructor",
      tone: "neutral",
    });
    expect(statusWords("__proto__")).toEqual({
      label: "Proto",
      tone: "neutral",
    });
    // As the browser gets them: the server's own keys, through JSON.
    const summary = JSON.parse(
      JSON.stringify({
        ...FIXTURE_SUMMARY,
        transitions: {},
        new_rows: 2,
        new_rows_by_status: Object.fromEntries([
          ["__proto__", { count: 1, payout_by_currency: { THB: "2" } }],
          ["constructor", { count: 1, payout_by_currency: { THB: "1" } }],
        ]),
      }),
    ) as typeof FIXTURE_SUMMARY;
    expect(
      changeRows(summary).map((row) => statusWords(row.to ?? "").label),
    ).toEqual(["Proto", "Constructor"]);
  });

  it("moneyWords > given an amount that came with no currency > then it prints with no code, never as THB or as unknown (#5211 round 2 review L4)", () => {
    expect(moneyWords({ unknown: "5" })).toBe("5.00");
    expect(moneyWords({ THB: "1920", unknown: "7.129" })).toBe(
      "1,920.00 THB · 7.12",
    );
  });

  it("statusWords > then the status pill's words and tone", () => {
    expect(statusWords("pending")).toEqual({
      label: "Pending",
      tone: "warning",
    });
    expect(statusWords("approved")).toEqual({
      label: "Approved",
      tone: "positive",
    });
    expect(statusWords("rejected")).toEqual({
      label: "Rejected",
      tone: "danger",
    });
    expect(statusWords("reversed")).toEqual({
      label: "Reversed",
      tone: "danger",
    });
    expect(statusWords("new")).toEqual({ label: "New", tone: "info" });
    expect(statusWords("")).toEqual({ label: "No status", tone: "neutral" });
    expect(statusWords("on_hold")).toEqual({
      label: "On hold",
      tone: "neutral",
    });
  });

  it("quietLine > then unchanged, held and skipped; the rarer skips only when there are some", () => {
    expect(quietLine(FIXTURE_SUMMARY)).toEqual([
      "Unchanged: 4,044",
      "Held, our checks decide: 5",
      "Skipped, would move a final status back: 3",
    ]);
    expect(
      quietLine({
        ...FIXTURE_SUMMARY,
        in_lookback: false,
        skipped_final: 7,
        skipped_never_stored_before_floor: 2,
      }),
    ).toEqual([
      "Unchanged: 4,044",
      "Held, our checks decide: 5",
      "Skipped, would move a final status back: 3",
      "Final rows left alone, month older than 4 months: 7",
      "Never stored before January 2026, not brought in: 2",
    ]);
  });

  it("quietLine > given a month inside the 4-month window > then no final-rows line, even with final rows skipped", () => {
    expect(
      quietLine({ ...FIXTURE_SUMMARY, in_lookback: true, skipped_final: 7 }),
    ).toEqual([
      "Unchanged: 4,044",
      "Held, our checks decide: 5",
      "Skipped, would move a final status back: 3",
    ]);
  });

  it("nothingWouldChange > only when nothing moves and the whole month was read", () => {
    expect(nothingWouldChange(FIXTURE_PREVIEW_NOTHING.summary)).toBe(true);
    expect(nothingWouldChange(FIXTURE_SUMMARY)).toBe(false);
    expect(
      nothingWouldChange({ ...FIXTURE_SUMMARY, transitions: {}, new_rows: 1 }),
    ).toBe(false);
    // Only new rows, none approved and no moves: the apply still brings them in.
    expect(
      nothingWouldChange({ ...FIXTURE_PREVIEW_NOTHING.summary, new_rows: 3 }),
    ).toBe(false);
    // The preview stopped at its page cap: the apply reads further, so the
    // page cannot say nothing would change.
    expect(
      nothingWouldChange({
        ...FIXTURE_PREVIEW_NOTHING.summary,
        truncated: true,
      }),
    ).toBe(false);
    // Held rows go to our checks on the apply, which may still decide them.
    expect(
      nothingWouldChange({ ...FIXTURE_PREVIEW_NOTHING.summary, held_rows: 5 }),
    ).toBe(false);
    // A row skipped because it would move a final status back stays skipped
    // on the apply too: nothing would move.
    expect(
      nothingWouldChange({
        ...FIXTURE_PREVIEW_NOTHING.summary,
        skipped_backwards: 3,
      }),
    ).toBe(true);
  });

  it("sameAsPartner > only when no partner row was skipped, so 1E may say the statuses match", () => {
    expect(sameAsPartner(FIXTURE_PREVIEW_NOTHING.summary)).toBe(true);
    for (const skipped of [
      { skipped_backwards: 3 },
      { skipped_final: 2, in_lookback: false },
      { skipped_never_stored_before_floor: 1 },
    ]) {
      expect(
        sameAsPartner({ ...FIXTURE_PREVIEW_NOTHING.summary, ...skipped }),
      ).toBe(false);
    }
  });
});

describe("refreshModel: who may do what (#4207)", () => {
  const can = (allowed: string[]) => (permission: string) =>
    allowed.includes(permission);

  it("a Super Admin at head office > then preview and apply", () => {
    expect(
      refreshGates({
        isHq: true,
        apiRole: "superadmin",
        can: can(["conversion:manage"]),
      }),
    ).toEqual({ mayPreview: true, mayApply: true });
    // The mock sign-in carries the admin's word for the same role.
    expect(
      refreshGates({
        isHq: true,
        apiRole: "super_admin",
        can: can(["conversion:manage"]),
      }),
    ).toEqual({ mayPreview: true, mayApply: true });
  });

  it("an approver with conversion:manage > then preview only", () => {
    expect(
      refreshGates({
        isHq: true,
        apiRole: "approver",
        can: can(["conversion:manage"]),
      }),
    ).toEqual({ mayPreview: true, mayApply: false });
  });

  it("a viewer > then neither", () => {
    expect(
      refreshGates({ isHq: true, apiRole: "viewer", can: can([]) }),
    ).toEqual({ mayPreview: false, mayApply: false });
    expect(
      refreshGates({ isHq: true, apiRole: undefined, can: can([]) }),
    ).toEqual({ mayPreview: false, mayApply: false });
  });

  it("an Editor (API rank support) holding conversion:manage > then neither: the server's floor is approver, and a built-in role passes on rank alone", () => {
    expect(
      refreshGates({
        isHq: true,
        apiRole: "support",
        can: can(["conversion:manage"]),
      }),
    ).toEqual({ mayPreview: false, mayApply: false });
    expect(
      refreshGates({
        isHq: true,
        apiRole: "editor",
        can: can(["conversion:manage"]),
      }),
    ).toEqual({ mayPreview: false, mayApply: false });
  });

  it("a custom role > then preview only with conversion:manage, as the server's permission check decides", () => {
    expect(
      refreshGates({
        isHq: true,
        apiRole: "ops_lead",
        can: can(["conversion:manage"]),
      }),
    ).toEqual({ mayPreview: true, mayApply: false });
    expect(
      refreshGates({ isHq: true, apiRole: "ops_lead", can: can([]) }),
    ).toEqual({ mayPreview: false, mayApply: false });
  });

  it("a country admin, even a Super Admin > then neither (the server is head office only)", () => {
    expect(
      refreshGates({
        isHq: false,
        apiRole: "superadmin",
        can: can(["conversion:manage"]),
      }),
    ).toEqual({ mayPreview: false, mayApply: false });
  });
});

const roleMatrixGates: { current: ReturnType<typeof refreshGates> } = {
  current: { mayPreview: false, mayApply: false },
};

describeRoleMatrix("refreshGates on the role matrix (#5307 C4)", {
  render(persona) {
    roleMatrixGates.current = refreshGates({
      isHq: persona.isHq,
      apiRole: persona.apiRole,
      can: (permission) => persona.can(permission),
    });
  },
  expect: {
    hqSuperAdmin(persona) {
      expect(persona.mayChangeGlobalSetting).toBe(true);
      expect(roleMatrixGates.current).toEqual({
        mayPreview: true,
        mayApply: true,
      });
    },
    countrySuperAdmin(persona) {
      expect(persona.apiRole).toBe("superadmin");
      expect(persona.isHq).toBe(false);
      expect(roleMatrixGates.current).toEqual({
        mayPreview: false,
        mayApply: false,
      });
    },
    regionLead(persona) {
      expect(persona.scope.kind).toBe("region");
      expect(roleMatrixGates.current).toEqual({
        mayPreview: false,
        mayApply: false,
      });
    },
    countryAdmin(persona) {
      expect(persona.scope.kind).toBe("country");
      expect(roleMatrixGates.current).toEqual({
        mayPreview: false,
        mayApply: false,
      });
    },
    viewer() {
      expect(roleMatrixGates.current).toEqual({
        mayPreview: false,
        mayApply: false,
      });
    },
    customRole(persona) {
      expect(persona.apiRole).toBe("night_shift");
      expect(roleMatrixGates.current).toEqual({
        mayPreview: false,
        mayApply: false,
      });
    },
  },
});

describe("refreshModel: the confirm step (#4207)", () => {
  it("reasonProblem > then the server's 10 to 500 characters, said before sending", () => {
    expect(reasonProblem("too short")).toBe(
      "Write at least 10 characters, so Platform activity says what you checked.",
    );
    expect(reasonProblem("Involve fixed the October approvals")).toBeNull();
    expect(reasonProblem("x".repeat(501))).toBe(
      "Keep the reason to 500 characters.",
    );
  });

  it("applyOutcome > given a clean run > then a toast that names the month", () => {
    expect(applyOutcome(FIXTURE_APPLY_DONE, "2026-10")).toEqual({
      kind: "toast",
      title: "October 2026 refreshed",
      text: "4,417 rows read again, 3 skipped, would move a final status back. Saved in Platform activity.",
    });
  });

  it("applyOutcome > given a replay > then it says nothing ran twice, and what that run did", () => {
    expect(
      applyOutcome({ ...FIXTURE_APPLY_DONE, replayed: true }, "2026-10"),
    ).toEqual({
      kind: "toast",
      title: "October 2026 was already refreshed",
      text: "This request ran before, so nothing ran twice. 4,417 rows read again, 3 skipped, would move a final status back. Saved in Platform activity.",
    });
  });

  it("applyOutcome > given a replay of a partial run > then still the amber notice with every warning, never the success toast", () => {
    expect(
      applyOutcome(
        {
          ...FIXTURE_APPLY_DONE,
          replayed: true,
          skipped_backwards: 0,
          partner_read_failed: true,
          failed_rows: 40,
        },
        "2026-10",
      ),
    ).toEqual({
      kind: "notice",
      title: "October 2026 refreshed in part",
      text: "This request ran before, so nothing ran twice. 4,417 rows read again, 40 rows failed and are tried again tonight, Involve Asia could not be read; the nightly run tries again. Saved in Platform activity.",
    });
    expect(
      applyOutcome(
        { ...FIXTURE_APPLY_DONE, replayed: true, deferred: true },
        "2026-10",
      ).kind,
    ).toBe("notice");
  });

  it("applyOutcome > given the partner could not be read or rows failed > then a notice, never a success toast", () => {
    expect(
      applyOutcome(
        {
          ...FIXTURE_APPLY_DONE,
          ingested: 0,
          skipped_backwards: 0,
          partner_read_failed: true,
        },
        "2026-10",
      ),
    ).toEqual({
      kind: "notice",
      title: "October 2026 refreshed in part",
      text: "0 rows read again, Involve Asia could not be read; the nightly run tries again. Saved in Platform activity.",
    });
    expect(
      applyOutcome(
        {
          ...FIXTURE_APPLY_DONE,
          skipped_backwards: 0,
          failed_rows: 4,
          truncated: "page_cap",
        },
        "2026-10",
      ),
    ).toEqual({
      kind: "notice",
      title: "October 2026 refreshed in part",
      text: "4,417 rows read again, 4 rows failed and are tried again tonight, stopped at the per-run limit; the nightly run carries on. Saved in Platform activity.",
    });
  });

  it("applyOutcome > given final rows left alone and rows never stored before the floor > then 1C says both", () => {
    expect(
      applyOutcome(
        {
          ...FIXTURE_APPLY_DONE,
          skipped_backwards: 0,
          skipped_final: 7,
          skipped_never_stored_before_floor: 2,
        },
        "2026-10",
      ),
    ).toEqual({
      kind: "toast",
      title: "October 2026 refreshed",
      text: "4,417 rows read again, 7 final rows left alone, 2 never stored before January 2026, not brought in. Saved in Platform activity.",
    });
    expect(
      applyOutcome(
        {
          ...FIXTURE_APPLY_DONE,
          skipped_backwards: 0,
          skipped_never_stored_before_floor: 1,
          never_stored_floor_cohort: undefined,
        },
        "2026-10",
      ).text,
    ).toBe(
      "4,417 rows read again, 1 never stored before the first month, not brought in. Saved in Platform activity.",
    );
  });

  it("applyOutcome > given a refusal > then a notice that nothing was written", () => {
    expect(
      applyOutcome(
        {
          operation_status: "refused",
          replayed: false,
          reason: "reconciliation_disabled",
        },
        "2026-10",
      ),
    ).toEqual({
      kind: "refusal",
      title: "October 2026 was not refreshed",
      text: "Involve reconciliation is switched off on this server. Nothing was written.",
    });
    expect(
      applyOutcome(
        { operation_status: "refused", replayed: false, reason: "locked" },
        "2026-10",
      ),
    ).toEqual({
      kind: "refusal",
      title: "October 2026 was not refreshed",
      text: "locked. Nothing was written.",
    });
  });
});

describe("refreshModel: an apply that failed (#4207)", () => {
  const NO_ANSWER =
    "We did not hear back from the server. The refresh may still be running; check Platform activity before you apply again.";

  it("applyFailure > given no answer at all > then it says what is known", () => {
    expect(applyFailure(noAnswer())).toBe(NO_ANSWER);
    expect(applyFailure(new Error("Request timed out."))).toBe(NO_ANSWER);
  });

  it("applyFailure > given a gateway or proxy answer (408, 502, 503, 504, 524) > then the same: the run may still be going behind it, so never 'Nothing was written'", () => {
    for (const status of [408, 502, 503, 504, 524]) {
      expect(
        applyFailure(
          serverAnswer(status, "<html><body>Gateway Time-out</body></html>"),
        ),
      ).toBe(NO_ANSWER);
    }
  });

  it("applyFailure > given the server refused (4xx) > then its own words", () => {
    expect(
      applyFailure(
        apiFailure("That preview has expired. Preview the change again.", 409),
      ),
    ).toBe("That preview has expired. Preview the change again.");
    // A refusal with no words: it was refused, so nothing was written.
    expect(applyFailure(serverAnswer(400, ""))).toBe(
      "The refresh was not applied. Nothing was written.",
    );
  });

  it("applyFailure > given the server says this same request is still running (409) > then keep the page open and press again, never reload", () => {
    // The server's own words say "Refresh", which a reload would obey and
    // lose the request id with it: the page says what to do instead.
    expect(
      applyFailure(
        apiFailure(
          "This change is still running. Refresh in a moment to see the result.",
          409,
        ),
      ),
    ).toBe(
      "This refresh is still running on the server. Keep this page open and press Apply refresh again when it finishes to see its result. It is the same request, so it does not run twice.",
    );
  });

  it("applyFailure > given the server says this request's run ended without finishing (409 failed earlier) > then it says part of the month may already be refreshed, where to look, and that applying again is safe (#5211 review L3)", () => {
    const STOPPED =
      "This refresh stopped before it finished, so part of the month may already be refreshed, and Platform activity may show only its start entry. Cancel, then press Preview changes again and apply: refreshing a month again is safe, as statuses only move forward.";
    expect(
      applyFailure(
        apiFailure(
          "This attempt failed earlier. Check the record, then preview it again.",
          409,
        ),
      ),
    ).toBe(STOPPED);
    // The raw AxiosError shape too.
    expect(
      applyFailure({
        response: {
          status: 409,
          data: {
            message:
              "This attempt failed earlier. Check the record, then preview it again.",
          },
        },
      }),
    ).toBe(STOPPED);
    // Only a 409 says so: another status keeps the server's words.
    expect(applyFailure(apiFailure("It failed earlier today.", 400))).toBe(
      "It failed earlier today.",
    );
  });

  it("applyFailure > given the server stopped with an error (500) > then never 'Nothing was written'", () => {
    expect(applyFailure(apiFailure("Internal server error", 500))).toBe(
      "Internal server error. Part of the month may already be refreshed; check Platform activity before you apply again.",
    );
  });

  it("applyFailure > given a raw AxiosError shape > then its nested status is read too", () => {
    expect(
      applyFailure({
        response: {
          status: 409,
          data: {
            message:
              "This change is still running. Refresh in a moment to see the result.",
          },
        },
      }),
    ).toMatch(/^This refresh is still running on the server\./);
    expect(
      applyFailure({ response: { status: 504, data: "<html></html>" } }),
    ).toBe(NO_ANSWER);
  });
});

describe("refreshModel: Refresh these conversion IDs (#4207)", () => {
  it("parseConversionIds > then the IDs split on | , spaces or new lines, each once", () => {
    expect(parseConversionIds("670041412 | 671101377")).toEqual({
      ids: ["670041412", "671101377"],
      error: null,
    });
    expect(parseConversionIds(" 670041412,671101377\n670041412 ")).toEqual({
      ids: ["670041412", "671101377"],
      error: null,
    });
  });

  it("parseConversionIds > given nothing > then it asks for an ID", () => {
    expect(parseConversionIds("  |  ")).toEqual({
      ids: [],
      error: "Enter at least one conversion ID.",
    });
  });

  it("parseConversionIds > given something that is not an ID > then it names it", () => {
    expect(parseConversionIds("670041412 67/00")).toEqual({
      ids: [],
      error: "Not a conversion ID: 67/00",
    });
  });

  it("parseConversionIds > given a letter, or more than 20 digits > then it names it, since an Involve conversion ID is digits only (#5211)", () => {
    expect(parseConversionIds("670041412 67004141a")).toEqual({
      ids: [],
      error: "Not a conversion ID: 67004141a",
    });
    expect(parseConversionIds("670041412 A_1-b")).toEqual({
      ids: [],
      error: "Not a conversion ID: A_1-b",
    });
    expect(parseConversionIds("1".repeat(21))).toEqual({
      ids: [],
      error: `Not a conversion ID: ${"1".repeat(21)}`,
    });
    expect(parseConversionIds("1".repeat(20)).ids).toEqual(["1".repeat(20)]);
  });

  it(`parseConversionIds > given more than ${MAX_REREAD_IDS} > then it asks for fewer`, () => {
    const many = Array.from({ length: MAX_REREAD_IDS + 1 }, (_, i) =>
      String(600000 + i),
    ).join(" ");
    expect(parseConversionIds(many)).toEqual({
      ids: [],
      error: `Up to ${MAX_REREAD_IDS} IDs at a time. You entered ${MAX_REREAD_IDS + 1}.`,
    });
  });
});

describe("refreshModel: the IDs box as a money operation (#5211)", () => {
  const SWITCH_WORDS =
    "Involve reconciliation is switched off on this server (INVOLVE_RECONCILIATION_ENABLED=false).";
  const NO_ANSWER_IDS =
    "We did not hear back from the server. These IDs may already have been read again; check Platform activity before you send them again. Sending them again here is the same request, so nothing is read twice.";
  const STILL_RUNNING_IDS =
    "These IDs are still being read on the server. Press Read again when it finishes to see the result. It is the same request, so nothing is read twice.";

  it("idsConfirm > then what it asks and what happens, for one ID and for many", () => {
    expect(idsConfirm(1)).toEqual({
      title: "Read 1 conversion again from Involve Asia?",
      consequence:
        "Involve Asia is asked again for this conversion, and our checks decide what is stored. Statuses move forward only, and members see the change at once.",
    });
    expect(idsConfirm(2)).toEqual({
      title: "Read 2 conversions again from Involve Asia?",
      consequence:
        "Involve Asia is asked again for each of them, one at a time, and our checks decide what is stored. Statuses move forward only, and members see the change at once.",
    });
  });

  it("idsResultRows > then one row per ID in the server's order, each failure in words", () => {
    expect(
      idsResultRows({
        operation_status: "completed",
        replayed: false,
        results: [
          {
            conversion_id: "670041412",
            ok: false,
            outcome: "not_found",
            before: null,
            after: null,
          },
          { conversion_id: "671101377", ok: true },
          {
            conversion_id: "672000001",
            ok: false,
            outcome: "read_failed",
            before: "pending",
            after: "pending",
          },
          { conversion_id: "672000002", ok: false, outcome: "new_outcome" },
        ],
      }),
    ).toEqual([
      {
        id: "670041412",
        ok: false,
        label: "Not read",
        tone: "danger",
        words: "Involve Asia has no conversion with this ID, or more than one.",
      },
      {
        id: "671101377",
        ok: true,
        label: "Read again",
        tone: "positive",
        words: "",
      },
      {
        id: "672000001",
        ok: false,
        label: "Not read",
        tone: "danger",
        words:
          "Involve Asia could not be read for this conversion, or it could not be stored. Try it again later.",
      },
      {
        id: "672000002",
        ok: false,
        label: "Not read",
        tone: "danger",
        words: "Involve Asia could not read this conversion.",
      },
    ]);
    expect(
      idsResultRows({ operation_status: "completed", replayed: false }),
    ).toEqual([]);
  });

  it("idsResultRows > then what happened to the stored status: the move, a new row, no change, or not stored by our checks (#5211 review L3)", () => {
    expect(
      idsResultRows({
        operation_status: "completed",
        replayed: false,
        results: [
          {
            conversion_id: "670041412",
            ok: true,
            outcome: "changed",
            before: "pending",
            after: "approved",
          },
          {
            conversion_id: "671101377",
            ok: true,
            outcome: "changed",
            before: null,
            after: "pending",
          },
          {
            conversion_id: "672000001",
            ok: true,
            outcome: "unchanged",
            before: "rejected",
            after: "rejected",
          },
          {
            conversion_id: "672000002",
            ok: true,
            outcome: "not_stored",
            before: null,
            after: null,
          },
        ],
      }),
    ).toEqual([
      {
        id: "670041412",
        ok: true,
        label: "Changed",
        tone: "positive",
        words: "Pending to Approved",
      },
      {
        id: "671101377",
        ok: true,
        label: "Changed",
        tone: "positive",
        words: "New: Pending",
      },
      {
        id: "672000001",
        ok: true,
        label: "No status change",
        tone: "neutral",
        words: "Rejected",
      },
      {
        id: "672000002",
        ok: true,
        label: "Not stored",
        tone: "warning",
        words: "Involve Asia sent it, but our checks did not store it.",
      },
    ]);
  });

  it("idsResultRows > given a failure row whose status moved > then the move, and that the read did not finish; never Not read (#5211 round 2 review Low 4)", () => {
    expect(
      idsResultRows({
        operation_status: "completed",
        replayed: false,
        results: [
          {
            conversion_id: "670041412",
            ok: false,
            outcome: "read_failed",
            before: "pending",
            after: "approved",
          },
          {
            conversion_id: "671101377",
            ok: false,
            outcome: "read_failed",
            before: null,
            after: "pending",
          },
          {
            conversion_id: "672000001",
            ok: false,
            outcome: "not_found",
            before: "pending",
            after: "rejected",
          },
          {
            conversion_id: "672000002",
            ok: false,
            outcome: "read_failed",
            before: "pending",
            after: "pending",
          },
        ],
      }),
    ).toEqual([
      {
        id: "670041412",
        ok: false,
        label: "Changed, not finished",
        tone: "warning",
        words:
          "Pending to Approved, but the read did not finish. Reading it again is safe.",
        unfinished: true,
      },
      {
        id: "671101377",
        ok: false,
        label: "Changed, not finished",
        tone: "warning",
        words:
          "New: Pending, but the read did not finish. Reading it again is safe.",
        unfinished: true,
      },
      {
        id: "672000001",
        ok: false,
        label: "Changed, not finished",
        tone: "warning",
        words:
          "Pending to Rejected, but the read did not finish. Reading it again is safe.",
        unfinished: true,
      },
      {
        id: "672000002",
        ok: false,
        label: "Not read",
        tone: "danger",
        words:
          "Involve Asia could not be read for this conversion, or it could not be stored. Try it again later.",
      },
    ]);
  });

  it("idsResultRows > given a failure row that names one status and leaves the other out > then it is no move: Not read (#5211 PR 6 review Low 2)", () => {
    // The server sends both; an answer may lack one (IdsRereadResult keeps
    // them optional), and a missing status is no stored row, like null.
    expect(
      idsResultRows({
        operation_status: "completed",
        replayed: false,
        results: [
          {
            conversion_id: "670041412",
            ok: false,
            outcome: "read_failed",
            after: null,
          },
          {
            conversion_id: "671101377",
            ok: false,
            outcome: "not_found",
            before: null,
          },
        ],
      }).map((row) => row.label),
    ).toEqual(["Not read", "Not read"]);
  });

  it("idsDoneWords > given a failure row whose status moved > then it is named as changed, not finished, never as not read (#5211 round 2 review Low 4)", () => {
    expect(
      idsDoneWords({
        operation_status: "completed",
        replayed: false,
        results: [
          {
            conversion_id: "670041412",
            ok: true,
            outcome: "changed",
            before: "pending",
            after: "approved",
          },
          {
            conversion_id: "671101377",
            ok: false,
            outcome: "read_failed",
            before: "pending",
            after: "approved",
          },
          {
            conversion_id: "672000001",
            ok: false,
            outcome: "not_found",
            before: null,
            after: null,
          },
        ],
      }),
    ).toBe(
      "Finished: 1 of 3 IDs read again. Changed, not finished: 671101377. Not read: 672000001. Saved in Platform activity.",
    );
  });

  it("idsDoneWords > then how many were read again, which were not, and that Platform activity has it; a replay says so first", () => {
    const answer = {
      operation_status: "completed" as const,
      replayed: false,
      results: [
        { conversion_id: "670041412", ok: false, reason: "not_found" },
        { conversion_id: "671101377", ok: true },
      ],
    };
    expect(idsDoneWords(answer)).toBe(
      "Finished: 1 of 2 IDs read again. Not read: 670041412. Saved in Platform activity.",
    );
    expect(idsDoneWords({ ...answer, replayed: true })).toBe(
      "This request ran before, so nothing ran twice. Finished: 1 of 2 IDs read again. Not read: 670041412. Saved in Platform activity.",
    );
  });

  it("idsPreviewFailure > given a refusal > then the server's words; given no clear answer > then that nothing was read again", () => {
    expect(idsPreviewFailure(apiFailure(SWITCH_WORDS, 403))).toBe(SWITCH_WORDS);
    expect(idsPreviewFailure(apiFailure("Internal server error", 500))).toBe(
      "Internal server error. Nothing was read again.",
    );
    expect(idsPreviewFailure(serverAnswer(504, "<html></html>"))).toBe(
      "The server did not answer. Nothing was read again.",
    );
    expect(idsPreviewFailure(noAnswer())).toBe(
      "Couldn't reach the server. Check your connection and try again. Nothing was read again.",
    );
  });

  it("idsApplyFailure > never says nothing was read unless the server refused it", () => {
    expect(idsApplyFailure(noAnswer())).toBe(NO_ANSWER_IDS);
    expect(idsApplyFailure(serverAnswer(524, "<html></html>"))).toBe(
      NO_ANSWER_IDS,
    );
    expect(idsApplyFailure(apiFailure("Internal server error", 500))).toBe(
      "Internal server error. Some of these IDs may already have been read again; check Platform activity before you send them again.",
    );
    expect(
      idsApplyFailure(
        apiFailure(
          "This change is still running. Refresh in a moment to see the result.",
          409,
        ),
      ),
    ).toBe(STILL_RUNNING_IDS);
    expect(idsApplyFailure(apiFailure(SWITCH_WORDS, 403))).toBe(SWITCH_WORDS);
    // #5211 review M1: a batch that stopped part-way, or failed.
    expect(
      idsApplyFailure(
        apiFailure(
          "This attempt failed earlier. Check the record, then preview it again.",
          409,
        ),
      ),
    ).toBe(
      "This batch stopped before it finished, so some of these IDs may have been read again, and Platform activity may have no entry saying how it ended. Cancel, then press Read these again: every ID is read again, and reading one twice is safe.",
    );
    expect(idsApplyFailure(serverAnswer(400, {}))).toBe(
      "These IDs were not read again. Nothing was written.",
    );
  });

  it("refusedAttempt > then only a refusal ends the request id, never no answer, a 5xx or 'still running'", () => {
    expect(refusedAttempt(apiFailure(SWITCH_WORDS, 403))).toBe(true);
    expect(
      refusedAttempt(
        apiFailure(
          "This attempt failed earlier. Check the record, then preview it again.",
          409,
        ),
      ),
    ).toBe(true);
    expect(refusedAttempt(noAnswer())).toBe(false);
    expect(refusedAttempt(serverAnswer(504, "<html></html>"))).toBe(false);
    expect(refusedAttempt(apiFailure("Internal server error", 500))).toBe(
      false,
    );
    expect(
      refusedAttempt(
        apiFailure(
          "This change is still running. Refresh in a moment to see the result.",
          409,
        ),
      ),
    ).toBe(false);
  });
});

describe("refreshModel: review round 3 (#4207)", () => {
  const CAPPED = FIXTURE_PREVIEW_CAPPED.summary;
  const CAP_WORDS =
    "The preview stopped after the first 5,000 rows (50 pages) from Involve Asia. Applying reads up to 500 pages, so it may approve more conversions and move more commission than the preview shows.";
  const TAIL =
    "Partner: Involve Asia. Statuses move forward only, and members see the change at once.";
  /** Only the 41 rejected and the 12 new rows: nothing becomes approved. */
  const NONE_APPROVED = {
    ...FIXTURE_SUMMARY,
    transitions: {
      "pending→rejected": {
        count: 41,
        payout_by_currency: { THB: "1920" },
      },
    },
    newly_approved: { count: 0, payout_by_currency: {} },
  };

  it("previewCapWords > given a preview that read the whole month > then nothing to say", () => {
    expect(previewCapWords(FIXTURE_SUMMARY)).toBeNull();
  });

  it("previewCapWords > given a preview that stopped at its page cap > then how far it read, and that the apply reads further (M1)", () => {
    expect(previewCapWords(CAPPED)).toBe(CAP_WORDS);
  });

  it("confirmConsequence > given a capped preview > then it says so first, and gives the counts as the first rows' only, never as what Apply does (M1)", () => {
    expect(confirmConsequence(CAPPED)).toBe(
      `${CAP_WORDS} In those rows, 312 conversions become approved, with 14,880.40 THB commission; members can withdraw their share once it is payable. ${HELD_5} 53 other changes. ${TAIL}`,
    );
  });

  it("confirmConsequence > given nothing becomes approved > then it says so, and in a capped preview only for the rows read (L3)", () => {
    const none = { ...NONE_APPROVED, held_rows: 0 };
    expect(confirmConsequence(none)).toBe(
      `No conversion becomes approved. 53 other changes. ${TAIL}`,
    );
    expect(
      confirmConsequence({
        ...none,
        partner_rows: 5000,
        pages_read: 50,
        truncated: true,
      }),
    ).toBe(
      `${CAP_WORDS} In those rows, no conversion becomes approved. 53 other changes. ${TAIL}`,
    );
  });

  it("confirmConsequence > given held rows and nothing else approved > then the held rows can become approved, never 'No conversion becomes approved' (#5191 review M1)", () => {
    expect(confirmConsequence(NONE_APPROVED)).toBe(
      `${HELD_5} 53 other changes. ${TAIL}`,
    );
    expect(
      confirmConsequence({ ...FIXTURE_PREVIEW_NOTHING.summary, held_rows: 1 }),
    ).toBe(
      `1 held conversion goes to our checks, which can release it with Involve Asia's status, so it can become approved. Its commission is not in this preview. 0 other changes. ${TAIL}`,
    );
    expect(
      confirmConsequence({
        ...NONE_APPROVED,
        partner_rows: 5000,
        pages_read: 50,
        truncated: true,
      }),
    ).toBe(`${CAP_WORDS} In those rows, ${HELD_5} 53 other changes. ${TAIL}`);
  });

  it("heldFoot > then the approved frame's words for held rows, which its count leaves out; null when none (#5191 review M1)", () => {
    expect(heldFoot(FIXTURE_SUMMARY)).toBe(
      "Not counted here: 5 held, which can still become approved",
    );
    expect(heldFoot({ ...FIXTURE_SUMMARY, held_rows: 1 })).toBe(
      "Not counted here: 1 held, which can still become approved",
    );
    expect(heldFoot({ ...FIXTURE_SUMMARY, held_rows: 0 })).toBeNull();
  });

  it("previewFrames and confirmConsequence > given approved conversions the partner now rejects > then they are named as take-backs, with their commission (L1)", () => {
    const summary = {
      ...FIXTURE_SUMMARY,
      transitions: {
        "approved→rejected": {
          count: 40,
          payout_by_currency: { THB: "2400.50" },
        },
        ...FIXTURE_SUMMARY.transitions,
      },
    };
    expect(previewFrames(summary)).toMatchObject({ other: 93, takenBack: 40 });
    expect(confirmConsequence(summary)).toBe(
      `312 conversions become approved, with 14,880.40 THB commission; members can withdraw their share once it is payable. ${HELD_5} 93 other changes. Of them, 40 approved conversions are now rejected by Involve Asia, with 2,400.50 THB commission: the members' cashback on them is taken back. ${TAIL}`,
    );
  });

  it("confirmConsequence > given one take-back, or take-backs to two statuses > then each named with its own money, never summed (L1)", () => {
    const one = {
      ...FIXTURE_SUMMARY,
      transitions: {
        ...FIXTURE_SUMMARY.transitions,
        "approved→rejected": { count: 1, payout_by_currency: { THB: "60" } },
      },
    };
    expect(confirmConsequence(one)).toContain(
      "54 other changes. Of them, 1 approved conversion is now rejected by Involve Asia, with 60.00 THB commission: the member's cashback on it is taken back.",
    );
    const two = {
      ...one,
      transitions: {
        ...one.transitions,
        "approved→reversed": {
          count: 2,
          payout_by_currency: { THB: "100", USD: "3" },
        },
      },
    };
    expect(previewFrames(two)).toMatchObject({ other: 56, takenBack: 3 });
    expect(confirmConsequence(two)).toContain(
      "56 other changes. Of them, 1 approved conversion is now rejected by Involve Asia, with 60.00 THB commission, and 2 approved conversions are now reversed by Involve Asia, with 100.00 THB · 3.00 USD commission: the members' cashback on them is taken back.",
    );
  });

  it("batchDoneWords > then how many IDs were read again, and which were not (L2)", () => {
    expect(
      batchDoneWords([
        { id: "670041412", ok: false },
        { id: "671101377", ok: true },
      ]),
    ).toBe("Finished: 1 of 2 IDs read again. Not read: 670041412.");
    expect(batchDoneWords([{ id: "670041412", ok: true }])).toBe(
      "Finished: 1 of 1 ID read again.",
    );
    expect(
      batchDoneWords([
        { id: "670041412", ok: false },
        { id: "671101377", ok: false },
      ]),
    ).toBe("Finished: 0 of 2 IDs read again. Not read: 670041412, 671101377.");
  });

  it("batchStoppedWords > then where the batch stopped, and which IDs were not read (founder, 2 Nov)", () => {
    expect(
      batchStoppedWords(
        [
          { id: "670041412", ok: false },
          { id: "671101377", ok: true },
        ],
        5,
        "Nightly partner re-read",
      ),
    ).toBe(
      "Stopped: Nightly partner re-read is switched off. 1 of 5 IDs read again; the rest were not read. Not read: 670041412.",
    );
    expect(batchStoppedWords([], 1, "Involve reconciliation")).toBe(
      "Stopped: Involve reconciliation is switched off. 0 of 1 ID read again; the rest were not read.",
    );
  });

  it("switchOffReason > then the switch read's words, or the page's own", () => {
    expect(switchOffReason("Partner changes wait.")).toBe(
      "Partner changes wait.",
    );
    expect(switchOffReason("")).toBe(
      "Involve reconciliation is switched off on this server.",
    );
  });
});
