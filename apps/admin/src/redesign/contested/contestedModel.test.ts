import { describe, expect, it } from "vitest";

import type { Permission } from "@/lib/rbac";

import { EMPTY_VALUE } from "../format";
import { isRefusal } from "../ui/refusal";
import {
  A01,
  A02,
  B1,
  B2,
  B3,
  claimantsPreview,
  memberPreview,
  refusalOf,
  strandedRow,
} from "./contestedFixtures";
import {
  amountsText,
  bangkokLine,
  compareDecimalText,
  contestedFrames,
  countLine,
  cutToSatang,
  hasServerAnswer,
  isSearchNotApplied,
  largestBalanceFirst,
  linkBody,
  linkConsequence,
  linkDoneWords,
  linkRefusedWords,
  linkState,
  listLine,
  maskedEmail,
  maskedPhone,
  mayLinkContested,
  memberAccountWords,
  paidWithdrawalsText,
  pinLink,
  refusalCodeWords,
  searchLine,
  searchProblem,
  serverWords,
  thbFigure,
  thbText,
  yesNo,
} from "./contestedModel";

const OFF = "Linking is switched off on the server";
const NOTHING =
  "The server sent no preview to confirm. Close this and open it again.";

describe("contestedModel (#4197)", () => {
  it("lets a head-office Admin, a Super Admin and a custom role holding withdraw:approve link; never the Accountant, an editor, a viewer or a country admin", () => {
    const none = () => false;
    const holds = (permission: Permission) => permission === "withdraw:approve";
    expect(mayLinkContested(true, "superadmin", none)).toBe(true);
    expect(mayLinkContested(true, "super_admin", none)).toBe(true);
    expect(mayLinkContested(true, "approver", none)).toBe(true);
    expect(mayLinkContested(true, "admin", none)).toBe(true);
    expect(mayLinkContested(true, "ops-lead", holds)).toBe(true);
    expect(mayLinkContested(true, "ops-lead", none)).toBe(false);
    expect(mayLinkContested(true, "accountant", holds)).toBe(false);
    expect(mayLinkContested(true, "editor", holds)).toBe(false);
    expect(mayLinkContested(true, "viewer", holds)).toBe(false);
    expect(mayLinkContested(true, undefined, holds)).toBe(false);
    expect(mayLinkContested(false, "superadmin", holds)).toBe(false);
    expect(mayLinkContested(false, "admin", none)).toBe(false);
  });

  it("cuts the server's text to 2 decimals and never rounds", () => {
    expect(cutToSatang("1234.567")).toBe("1234.56");
    expect(cutToSatang("3.125")).toBe("3.12");
    expect(cutToSatang("0.375")).toBe("0.37");
    expect(cutToSatang(" 1250.5 ")).toBe("1250.5");
    expect(cutToSatang("512")).toBe("512");
    expect(cutToSatang("-1.5")).toBeNull();
    expect(cutToSatang("1e3")).toBeNull();
    expect(cutToSatang("")).toBeNull();
    expect(thbText("3.125")).toBe("3.12 THB");
    expect(thbText("0.375")).toBe("0.37 THB");
    expect(thbText("1250.5")).toBe("1,250.50 THB");
    expect(thbText("512")).toBe("512.00 THB");
    expect(thbText("abc")).toBe(EMPTY_VALUE);
    expect(thbText(null)).toBe(EMPTY_VALUE);
  });

  it("stays exact past what a float can hold", () => {
    expect(thbText("12345678901234567.899")).toBe(
      "12,345,678,901,234,567.89 THB",
    );
    expect(thbFigure("16843.599")).toBe("16,843.59");
    expect(thbFigure("0")).toBe("0.00");
  });

  it("shows each currency cut and never adds them", () => {
    expect(amountsText({ THB: "120.505", USD: "7.5" })).toBe(
      "120.50 THB · 7.50 USD",
    );
    expect(amountsText({})).toBe(EMPTY_VALUE);
    expect(amountsText(undefined)).toBe(EMPTY_VALUE);
  });

  it("never shows more of a phone or an email than the server's masks", () => {
    expect(maskedPhone("***5678")).toBe("***5678");
    expect(maskedPhone("+66800000001")).toBe("***0001");
    expect(maskedPhone("(none)")).toBe(EMPTY_VALUE);
    expect(maskedPhone("")).toBe(EMPTY_VALUE);
    expect(maskedEmail("s***@example.com")).toBe("s***@example.com");
    expect(maskedEmail("member1@example.test")).toBe("m***@example.test");
    expect(maskedEmail("(none)")).toBe(EMPTY_VALUE);
    expect(maskedEmail(undefined)).toBe(EMPTY_VALUE);
  });

  it("orders balances exactly, largest first, ties in the server's order", () => {
    expect(
      compareDecimalText("90071992547409931.99", "90071992547409931.98"),
    ).toBeGreaterThan(0);
    expect(compareDecimalText("10.5", "9.75")).toBeGreaterThan(0);
    expect(compareDecimalText("007.50", "7.5")).toBe(0);
    expect(compareDecimalText("abc", "0")).toBeLessThan(0);
    const rows = [
      strandedRow({
        account_id: "665f0c0ffee0000000000a01",
        balance_thb: "89.99",
      }),
      strandedRow({
        account_id: "665f0c0ffee0000000000a02",
        balance_thb: "1250.5",
      }),
      strandedRow({
        account_id: "665f0c0ffee0000000000a03",
        balance_thb: "89.990",
      }),
      strandedRow({
        account_id: "665f0c0ffee0000000000a04",
        balance_thb: "512",
      }),
    ];
    expect(largestBalanceFirst(rows).map((row) => row.account_id)).toEqual([
      "665f0c0ffee0000000000a02",
      "665f0c0ffee0000000000a04",
      "665f0c0ffee0000000000a01",
      "665f0c0ffee0000000000a03",
    ]);
  });

  it("draws the frames from the server's totals and says when more than 200 match", () => {
    const cut = {
      rows: [strandedRow()],
      total: 245,
      truncated: true,
      total_thb: "16843.599",
    };
    expect(contestedFrames(cut)).toEqual([
      { label: "Accounts with no owner", value: "245", unit: "accounts" },
      { label: "Money in them", value: "16,843.59", unit: "THB" },
    ]);
    expect(countLine(cut)).toBe("1 of 245 accounts");
    expect(listLine(cut)).toBe(
      "Largest balance first. More than 200 accounts match, so only the first 200 by account ID are listed. The frames count all 245.",
    );
    const one = {
      rows: [strandedRow()],
      total: 1,
      truncated: false,
      total_thb: "1250.5",
    };
    expect(contestedFrames(one)[0]).toEqual({
      label: "Accounts with no owner",
      value: "1",
      unit: "account",
    });
    expect(countLine(one)).toBe("1 account");
    expect(listLine(one)).toBe("Largest balance first.");
  });

  it("writes times in Bangkok whatever the machine's zone", () => {
    expect(bangkokLine("2025-03-14T02:30:00.000Z")).toBe("14/03/2025 · 09:30");
    expect(bangkokLine("2026-06-02T17:05:00.000Z")).toBe("03/06/2026 · 00:05");
    expect(bangkokLine(null)).toBe(EMPTY_VALUE);
    expect(bangkokLine("not a date")).toBe(EMPTY_VALUE);
  });

  it("words a member's paid withdrawals, yes or no, and the server's refusal codes", () => {
    expect(
      paidWithdrawalsText({
        settled_withdrawals: 0,
        settled_amount_by_currency: {},
      }),
    ).toBe("None");
    expect(
      paidWithdrawalsText({
        settled_withdrawals: 1,
        settled_amount_by_currency: { THB: "60" },
      }),
    ).toBe("1 withdrawal · 60.00 THB");
    expect(
      paidWithdrawalsText({
        settled_withdrawals: 2,
        settled_amount_by_currency: { THB: "120.505" },
      }),
    ).toBe("2 withdrawals · 120.50 THB");
    expect(refusalCodeWords("user_gained_link")).toBe(
      "This member got a MyCashback link while you were deciding. Nothing was written.",
    );
    expect(refusalCodeWords("something_new")).toBe("something_new");
    expect(refusalCodeWords(undefined)).toBe("The server gave no reason.");
    expect(yesNo(true)).toBe("Yes");
    expect(yesNo(false)).toBe("No");
  });

  it("turns Link on only for a previewed member the server allows, checking the switch first", () => {
    const ok = memberPreview(A01, B1);
    const base = {
      switchOff: false,
      switchPending: false,
      userId: B1,
      preview: { data: ok, error: null },
    };
    expect(linkState(base)).toEqual({ kind: "on" });
    expect(linkState({ ...base, switchOff: true })).toEqual({
      kind: "off",
      reason: OFF,
    });
    expect(linkState({ ...base, switchPending: true })).toEqual({
      kind: "off",
      reason: "Checking the linking switch",
    });
    expect(
      linkState({ ...base, preview: { data: undefined, error: null } }),
    ).toEqual({ kind: "off", reason: "Checking this member" });
    expect(
      linkState({
        ...base,
        preview: {
          data: undefined,
          error: {
            status: 404,
            data: { statusCode: 404, message: "That user does not exist." },
          },
        },
      }),
    ).toEqual({ kind: "off", reason: "That user does not exist." });
    expect(
      linkState({
        ...base,
        userId: B3,
        preview: { data: memberPreview(A02, B3), error: null },
      }),
    ).toEqual({ kind: "off", reason: refusalOf(A02, B3) });
    expect(
      linkState({
        ...base,
        preview: {
          data: { ...ok, summary: { ...ok.summary, apply_enabled: false } },
          error: null,
        },
      }),
    ).toEqual({ kind: "off", reason: OFF });
    expect(linkState({ ...base, userId: B2 })).toEqual({
      kind: "off",
      reason: NOTHING,
    });
    expect(
      linkState({
        ...base,
        preview: { data: { ...ok, preview_token: undefined }, error: null },
      }),
    ).toEqual({ kind: "off", reason: NOTHING });
  });

  it("pins only a preview the server allowed, and Link sends exactly the six DTO fields", () => {
    const pinned = pinLink(memberPreview(A01, B2), "key-0001-aaaaaaaaaaaa");
    expect(pinned).toMatchObject({
      accountId: A01,
      accountLabel: "4410023187",
      userId: B2,
      token: "tok-a01-b2-aaaaaaaaaaaa",
      balance: "1250.5",
      key: "key-0001-aaaaaaaaaaaa",
    });
    expect(pinned?.warnings).toHaveLength(1);
    expect(pinned?.warnings[0]).toContain(B1);
    expect(pinLink(memberPreview(A02, B3), "key-0002-aaaaaaaaaaaa")).toBeNull();
    expect(pinLink(claimantsPreview(A01), "key-0003-aaaaaaaaaaaa")).toBeNull();
    expect(
      pinLink(
        { ...memberPreview(A01, B1), preview_token: undefined },
        "key-0004-aaaaaaaaaaaa",
      ),
    ).toBeNull();
    if (pinned === null) throw new Error("expected a pinned link");
    expect(
      linkBody(pinned, "  Checked the MyCashback registration email  "),
    ).toEqual({
      account_id: A01,
      user_id: B2,
      reason: "Checked the MyCashback registration email",
      confirm: true,
      preview_token: "tok-a01-b2-aaaaaaaaaaaa",
      idempotency_key: "key-0001-aaaaaaaaaaaa",
    });
  });

  it("words the consequence and the outcome from the server's answer", () => {
    const pinned = {
      accountLabel: "4410023187",
      userId: B1,
      balance: "1250.5",
    };
    expect(linkConsequence(pinned)).toBe(
      `Member ${B1} gets this account's balance of 1,250.50 THB. They can then withdraw it; the other members cannot.`,
    );
    expect(
      linkDoneWords({ operation_status: "completed", replayed: false }, pinned),
    ).toBe(
      `You linked account 4410023187 to member ${B1}. Saved in Platform activity.`,
    );
    expect(
      linkDoneWords({ operation_status: "completed", replayed: true }, pinned),
    ).toBe(
      `Account 4410023187 was already linked to member ${B1} by your first press. Saved in Platform activity.`,
    );
    expect(
      linkRefusedWords({
        operation_status: "refused",
        replayed: false,
        refusal: "user_already_linked",
        message: " The server's own sentence. ",
      }),
    ).toBe("Not linked: The server's own sentence.");
    expect(
      linkRefusedWords({
        operation_status: "refused",
        replayed: false,
        refusal: "user_gained_link",
      }),
    ).toBe(
      "Not linked: This member got a MyCashback link while you were deciding. Nothing was written.",
    );
  });

  it("tells a server answer from no answer, and a refusal from a failure", () => {
    expect(hasServerAnswer({ status: 409, data: {} })).toBe(true);
    expect(hasServerAnswer({ response: { status: 500 } })).toBe(true);
    expect(
      hasServerAnswer(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ),
    ).toBe(false);
    expect(hasServerAnswer(null)).toBe(false);
    expect(isRefusal({ status: 403, data: { message: "Refused." } })).toBe(
      true,
    );
    expect(isRefusal({ status: 500 })).toBe(false);
    expect(
      serverWords({
        status: 403,
        data: {
          statusCode: 403,
          message: "Money and attribution decisions are HQ-only.",
        },
      }),
    ).toBe("Money and attribution decisions are HQ-only.");
    expect(serverWords(undefined)).toBe("The server did not answer.");
  });

  it("words a member's account from the server's own flags: Not found, Disabled or Active", () => {
    expect(memberAccountWords({ exists: false, disabled: false })).toBe(
      "Not found",
    );
    expect(memberAccountWords({ exists: false, disabled: true })).toBe(
      "Not found",
    );
    expect(memberAccountWords({ exists: true, disabled: true })).toBe(
      "Disabled",
    );
    expect(memberAccountWords({ exists: true, disabled: false })).toBe(
      "Active",
    );
  });

  it("refuses only a search the API would refuse, in the API's own words", () => {
    expect(searchProblem("4".repeat(254))).toBeNull();
    expect(searchProblem("4".repeat(255))).toBe(
      "q must be shorter than or equal to 254 characters",
    );
    expect(searchProblem("   ")).toBeNull();
  });

  it("knows a search the server ignored, and words the 200-row cut for a search", () => {
    expect(
      isSearchNotApplied(
        new Error(
          "Search is not available on this server yet. Find the account in the full list.",
        ),
      ),
    ).toBe(true);
    expect(isSearchNotApplied(new Error("down"))).toBe(false);
    expect(isSearchNotApplied({ status: 500 })).toBe(false);
    expect(searchLine({ total: 3, truncated: false })).toBe(
      "Largest balance first.",
    );
    expect(searchLine({ total: 230, truncated: true })).toBe(
      "Largest balance first. More than 200 accounts match this search, so only the first 200 by account ID are listed.",
    );
  });
});
