import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import type { Permission } from "@/lib/rbac";

import {
  MEMBER_A,
  MEMBER_B,
  claimRef,
  unclaimedList,
  unclaimedRow,
} from "./unclaimedFixtures";
import {
  attachOffered,
  attachOutcome,
  blockWords,
  canAttach,
  claimsLine,
  countLine,
  failedEarlier,
  hasServerAnswer,
  lockedByAnother,
  previewRequired,
  isAnotherProgramme,
  isMemberId,
  memberFixed,
  moneyText,
  payoutByCurrency,
  attachRefusalWords,
  unclaimedPageSize,
  unclaimedPageSizeParam,
  startingMember,
  startingOrderNumber,
} from "./unclaimedModel";

/**
 * Recorded fixture 116, read from apps/api (not copied): the API's recorded
 * specs replay it, so if the service's words for an expired preview change,
 * the fixture is re-recorded and this test goes red.
 */
const FIXTURE_116 = JSON.parse(
  readFileSync(
    resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../api/src/test-support/recorded/admin-money-operations/116-preview-at-the-end-of-its-15-minutes-is-refused.json",
    ),
    "utf8",
  ),
) as { response: { status: number; body: Record<string, unknown> } };

const all = () => true;
const none = () => false;
const only = (p: Permission) => (q: Permission) => q === p;

describe("unclaimedModel: money", () => {
  it("cuts to 2 decimals, never rounds, with the order's own currency", () => {
    expect(moneyText("1234.567", "THB")).toBe("1,234.56 THB");
    expect(moneyText("49.995", "USD")).toBe("49.99 USD");
  });

  it("prints no code when the currency is missing, never THB", () => {
    expect(moneyText("10.50", null)).toBe("10.50");
    expect(moneyText("10.50", undefined)).toBe("10.50");
  });

  it("dashes a missing amount", () => {
    expect(moneyText(null, "THB")).toBe("—");
    expect(moneyText("", "THB")).toBe("—");
  });

  it("keeps each currency on its own line, never adds them", () => {
    expect(payoutByCurrency({ USD: "18.75", THB: "49.40" })).toEqual([
      "49.40 THB",
      "18.75 USD",
    ]);
    expect(payoutByCurrency({})).toEqual([]);
  });

  it('prints the server\'s no-currency key with no code, never as "unknown" or THB', () => {
    expect(payoutByCurrency({ unknown: "12.345", USD: "1.00" })).toEqual([
      "1.00 USD",
      "12.34",
    ]);
  });
});

describe("unclaimedModel: counts and lines", () => {
  it("counts orders across every page", () => {
    expect(countLine(1)).toBe("1 unclaimed order");
    expect(countLine(120)).toBe("120 unclaimed orders");
  });

  it("says how many claims name the order", () => {
    expect(claimsLine(unclaimedRow({ claims: [] }))).toBe("No claim");
    expect(claimsLine(unclaimedRow())).toBe("1 claim");
    expect(
      claimsLine(
        unclaimedRow({ claims: [claimRef(), claimRef({ claim_id: "c9" })] }),
      ),
    ).toBe("2 claims");
  });

  it("marks a claim from another programme only when both ids are known", () => {
    const row = unclaimedRow({ offer_id: 5030 });
    expect(isAnotherProgramme(claimRef({ provider_offer_id: 7 }), row)).toBe(
      true,
    );
    expect(isAnotherProgramme(claimRef({ provider_offer_id: 5030 }), row)).toBe(
      false,
    );
    expect(isAnotherProgramme(claimRef({ provider_offer_id: null }), row)).toBe(
      false,
    );
    expect(
      isAnotherProgramme(
        claimRef({ provider_offer_id: 7 }),
        unclaimedRow({ offer_id: null }),
      ),
    ).toBe(false);
  });

  it("words a known block or refusal, and keeps an unknown code as sent", () => {
    expect(blockWords("claims_conflict")).toBe(
      "Two or more members claimed it",
    );
    expect(blockWords("new_block")).toBe("new_block");
    expect(attachRefusalWords("user_disabled")).toBe("That member is disabled");
    expect(attachRefusalWords("new_refusal")).toBe("new_refusal");
    expect(attachRefusalWords(undefined)).toBe("refused");
    expect(attachRefusalWords("cap_currency_hold")).toBe(
      "Held because the order's currency is not the one its programme's caps are in",
    );
  });
});

describe("unclaimedModel: who may attach", () => {
  it("needs head office and the approver floor, as the API's RolesGuard", () => {
    expect(canAttach(true, "superadmin", none)).toBe(true);
    expect(canAttach(true, "approver", none)).toBe(true);
    expect(canAttach(true, "viewer", all)).toBe(false);
    expect(canAttach(true, "support", all)).toBe(false);
    expect(canAttach(true, undefined, all)).toBe(false);
  });

  it("lets a custom role through only with conversion:manage", () => {
    expect(canAttach(true, "ops_custom", only("conversion:manage"))).toBe(true);
    expect(canAttach(true, "ops_custom", only("withdraw:approve"))).toBe(false);
  });

  it("refuses a country-scoped Super Admin", () => {
    expect(canAttach(false, "superadmin", all)).toBe(false);
  });

  it("offers Attach only with no block and claims read", () => {
    const list = unclaimedList();
    expect(attachOffered(unclaimedRow(), list, true, true)).toBe(true);
    expect(attachOffered(unclaimedRow(), list, false, true)).toBe(false);
    expect(
      attachOffered(
        unclaimedRow({ attach_block: "fx_pending" }),
        list,
        true,
        true,
      ),
    ).toBe(false);
    expect(
      attachOffered(
        unclaimedRow(),
        unclaimedList({ claims_complete: false }),
        true,
        true,
      ),
    ).toBe(false);
  });

  it("offers an order no claim names only to a Super Admin (CLAIM_ATTACH_NO_CLAIM_SUPER_ADMIN)", () => {
    const list = unclaimedList();
    const noClaimRow = unclaimedRow({ claims: [], claimant_ids: [] });
    expect(attachOffered(noClaimRow, list, true, true)).toBe(true);
    expect(attachOffered(noClaimRow, list, true, false)).toBe(false);
    // A claimed order is unchanged for an approver.
    expect(attachOffered(unclaimedRow(), list, true, false)).toBe(true);
  });
});

describe("unclaimedModel: the form's start", () => {
  it("starts on the only claimant and their order number, fixed", () => {
    const row = unclaimedRow({
      order_numbers: ["A1", "B2"],
      claims: [claimRef({ order_number: "B2" })],
      claimant_ids: [MEMBER_A],
    });
    expect(startingMember(row)).toBe(MEMBER_A);
    expect(startingOrderNumber(row)).toBe("B2");
    expect(memberFixed(row)).toBe(true);
  });

  it("starts empty and editable with no claimant or two", () => {
    const none = unclaimedRow({
      claims: [],
      claimant_ids: [],
      order_numbers: ["A1", "B2"],
    });
    expect(startingMember(none)).toBe("");
    expect(startingOrderNumber(none)).toBe("A1");
    expect(memberFixed(none)).toBe(false);
    const two = unclaimedRow({ claimant_ids: [MEMBER_A, MEMBER_B] });
    expect(startingMember(two)).toBe("");
    expect(memberFixed(two)).toBe(false);
  });

  it("accepts a member id of 24 hex characters only", () => {
    expect(isMemberId(MEMBER_A)).toBe(true);
    expect(isMemberId(` ${MEMBER_A.toUpperCase()} `)).toBe(true);
    expect(isMemberId(MEMBER_A.slice(1))).toBe(false);
    expect(isMemberId("somchai@example.com")).toBe(false);
  });
});

describe("unclaimedModel: outcomes", () => {
  it("reads completed, refused, and anything else as unknown", () => {
    expect(attachOutcome({ operation_status: "completed" })).toBe("done");
    expect(attachOutcome({ operation_status: "refused" })).toBe("refused");
    expect(attachOutcome({})).toBe("unknown");
    expect(attachOutcome(undefined)).toBe("unknown");
  });

  it("counts a 4xx as an answer, a 5xx or no reply as none", () => {
    expect(hasServerAnswer({ status: 409 })).toBe(true);
    expect(hasServerAnswer({ response: { status: 400 } })).toBe(true);
    expect(hasServerAnswer({ status: 500 })).toBe(false);
    expect(hasServerAnswer({ response: { status: 504 } })).toBe(false);
    expect(hasServerAnswer(new Error("Network Error"))).toBe(false);
  });

  it("keeps the request on a 401 or an uncoded 403, which never read the stored run", () => {
    expect(hasServerAnswer({ status: 401 })).toBe(false);
    expect(hasServerAnswer({ response: { status: 403, data: {} } })).toBe(
      false,
    );
    expect(hasServerAnswer({ status: 403, data: { code: "HQ_ONLY" } })).toBe(
      true,
    );
    expect(
      hasServerAnswer({ status: 409, data: { code: "OPERATION_IN_PROGRESS" } }),
    ).toBe(false);
  });

  it("keeps the request on an edge 408 or 429, which never read the stored run", () => {
    expect(hasServerAnswer({ status: 408 })).toBe(false);
    expect(hasServerAnswer({ response: { status: 429, data: {} } })).toBe(
      false,
    );
  });

  it("reads another admin's lock as an answer, and this request's own run as none", () => {
    const another = {
      status: 409,
      data: {
        code: "OPERATION_IN_PROGRESS",
        message:
          "Another admin is already running this on the same record. Nothing was written. Refresh and check the result.",
      },
    };
    const own = {
      status: 409,
      data: {
        code: "OPERATION_IN_PROGRESS",
        message:
          "This change is still running. Refresh in a moment to see the result.",
      },
    };
    expect(lockedByAnother(another)).toBe(true);
    expect(hasServerAnswer(another)).toBe(true);
    expect(lockedByAnother(own)).toBe(false);
    expect(hasServerAnswer(own)).toBe(false);
  });

  it("knows the real expired-preview 409 (no code: the API filter drops it) and nothing else", () => {
    // Fixture 116's reply, read from the API's recorded file.
    const real = {
      response: {
        status: FIXTURE_116.response.status,
        data: FIXTURE_116.response.body,
      },
    };
    expect(real.response.status).toBe(409);
    expect(real.response.data).not.toHaveProperty("code");
    expect(previewRequired(real)).toBe(true);
    // Still known if the API one day lets the code through.
    expect(
      previewRequired({
        status: 409,
        data: { code: "PREVIEW_REQUIRED", message: "Preview again." },
      }),
    ).toBe(true);
    // Another code with the same words, or the words on another status.
    expect(
      previewRequired({
        status: 409,
        data: { code: "OTHER", message: real.response.data.message },
      }),
    ).toBe(false);
    expect(
      previewRequired({
        response: { status: 400, data: real.response.data },
      }),
    ).toBe(false);
    expect(
      previewRequired({
        status: 409,
        data: { message: "This record changed after you previewed it." },
      }),
    ).toBe(false);
    expect(previewRequired(new Error("Network Error"))).toBe(false);
  });

  it("knows a 409 OPERATION_FAILED_EARLIER and nothing else", () => {
    expect(
      failedEarlier({
        response: { status: 409, data: { code: "OPERATION_FAILED_EARLIER" } },
      }),
    ).toBe(true);
    expect(failedEarlier({ status: 409, data: {} })).toBe(false);
    expect(failedEarlier(new Error("Network Error"))).toBe(false);
  });
});

describe("unclaimedModel: Show's size in the address", () => {
  it("reads one of Show's sizes, and anything else as the kit's default", () => {
    expect(unclaimedPageSize(new URLSearchParams("size=10"))).toBe(10);
    expect(unclaimedPageSize(new URLSearchParams("size=50"))).toBe(50);
    expect(unclaimedPageSize(new URLSearchParams("size=100"))).toBe(25);
    expect(unclaimedPageSize(new URLSearchParams("size=1e1"))).toBe(25);
    expect(unclaimedPageSize(new URLSearchParams(""))).toBe(25);
  });

  it("writes no size for the default", () => {
    expect(unclaimedPageSizeParam(25)).toBeNull();
    expect(unclaimedPageSizeParam(10)).toBe(10);
    expect(unclaimedPageSizeParam(7)).toBeNull();
  });
});
