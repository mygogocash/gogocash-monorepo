import {
  ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE,
  ADMIN_V2_POINT_GRANT_MAX_POINTS,
  ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH,
  type AdminV2MemberLookupHit,
} from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import {
  canGivePoints,
  failureKind,
  giveLabel,
  grantRequest,
  isAlreadyGiven,
  memberWords,
  pointsCheck,
  pointsNameCheck,
} from "./givePointsModel";

const MEMBER: AdminV2MemberLookupHit = {
  userId: "665f0c0ffee00000000000a1",
  name: { displayName: "somchai.k", source: "username" },
  status: "active",
  walletFrozen: false,
  walletFrozenAt: null,
  matchedBy: "email",
};

describe("canGivePoints: the grant's guard, @Roles('superadmin') with @MoneyApproval()", () => {
  it.each([
    ["Super Admin", "super_admin", "superadmin", true],
    ["Super Admin (API id only)", undefined, "superadmin", true],
    ["Super Admin (admin id only)", "super_admin", undefined, true],
    ["Accountant", "accountant", "accountant", true],
    ["Accountant (API id only)", undefined, "accountant", true],
    ["Accountant (admin id only)", "accountant", undefined, true],
    ["Admin", "admin", "approver", false],
    ["Editor", "editor", "support", false],
    ["Viewer", "viewer", "viewer", false],
    ["nobody", undefined, undefined, false],
  ] as const)("given %s > then %s", (_who, role, apiRole, expected) => {
    expect(canGivePoints(role, apiRole)).toBe(expected);
  });

  // Review round 2, L2: the member lookup the form needs (BE-05) admits
  // support and up or the built-in Accountant, so a custom role gets 403 on
  // every lookup, whether or not it holds withdraw:approve.
  it("given a custom role > then the rule", () => {
    expect(canGivePoints("finance_ops", "finance_ops")).toBe(false);
  });
});

describe("pointsCheck: whole points, 1 to 10,000,000", () => {
  it.each([
    ["200", 200],
    [" 7 ", 7],
    ["007", 7],
    ["1", 1],
    [String(ADMIN_V2_POINT_GRANT_MAX_POINTS), ADMIN_V2_POINT_GRANT_MAX_POINTS],
  ])("given %j > then %d", (raw, value) => {
    expect(pointsCheck(raw)).toEqual({ value, problem: null });
  });

  it.each([
    "0",
    "-3",
    "1.5",
    "1e3",
    "1,000",
    "ten",
    String(ADMIN_V2_POINT_GRANT_MAX_POINTS + 1),
    "99999999999999999999",
  ])("given %j > then refused with the rule", (raw) => {
    expect(pointsCheck(raw)).toEqual({
      value: null,
      problem: "Points must be a whole number from 1 to 10,000,000.",
    });
  });

  it("given nothing typed > then no value and no problem yet", () => {
    expect(pointsCheck("  ")).toEqual({ value: null, problem: null });
  });
});

describe("pointsNameCheck: the API's label rule", () => {
  it("given a name with spaces around > then trimmed", () => {
    expect(pointsNameCheck("  Quest bonus 2026-10 ")).toEqual({
      value: "Quest bonus 2026-10",
      problem: null,
    });
  });

  it("given a Thai name with combining marks > then kept as typed", () => {
    expect(pointsNameCheck("โบนัสเควส ตุลาคม")).toEqual({
      value: "โบนัสเควส ตุลาคม",
      problem: null,
    });
  });

  it("given the longest name > then accepted; one more > then refused", () => {
    const longest = "a".repeat(ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH);
    expect(pointsNameCheck(longest).value).toBe(longest);
    expect(pointsNameCheck(`${longest}a`)).toEqual({
      value: null,
      problem: "Use 120 characters or fewer.",
    });
  });

  it("given a line break or a tab inside > then refused", () => {
    expect(pointsNameCheck("Quest\tbonus")).toEqual({
      value: null,
      problem: "Remove line breaks and tabs from the name.",
    });
    expect(pointsNameCheck("Quest\nbonus").value).toBeNull();
  });

  // Review round 2, L4: each end of the ranges the API scans (C0, DEL, C1).
  it.each([
    ["U+0000", "\u0000"],
    ["U+001F", "\u001f"],
    ["U+007F (DEL)", "\u007f"],
    ["U+0080", "\u0080"],
    ["U+0085 (next line)", "\u0085"],
    ["U+009F", "\u009f"],
  ])("given %s inside > then refused", (_name, control) => {
    expect(pointsNameCheck(`Quest${control}bonus`)).toEqual({
      value: null,
      problem: "Remove line breaks and tabs from the name.",
    });
  });

  it.each([
    ["U+0020 (space)", " "],
    ["U+007E (tilde)", "~"],
    ["U+00A0 (no-break space)", "\u00a0"],
  ])("given %s inside > then kept", (_name, character) => {
    expect(pointsNameCheck(`Quest${character}bonus`)).toEqual({
      value: `Quest${character}bonus`,
      problem: null,
    });
  });

  it("given nothing typed > then no value and no problem yet", () => {
    expect(pointsNameCheck("   ")).toEqual({ value: null, problem: null });
  });
});

describe("giveLabel: the button says the amount", () => {
  it.each([
    [null, "Give points"],
    [1, "Give 1 point"],
    [200, "Give 200 points"],
    [10_000_000, "Give 10,000,000 points"],
  ] as const)("given %j > then %s", (points, label) => {
    expect(giveLabel(points)).toBe(label);
  });
});

describe("grantRequest: the member whose name shows is the one who gets them", () => {
  it("given a found member and a whole form > then the body names the member by ID", () => {
    expect(
      grantRequest(MEMBER, { pointName: " Quest fix ", points: "50" }),
    ).toEqual({
      point_name: "Quest fix",
      point_amount: 50,
      user: MEMBER.userId,
    });
  });

  it("given no member > then nothing to send", () => {
    expect(
      grantRequest(null, { pointName: "Quest fix", points: "50" }),
    ).toBeNull();
  });

  it("given a frozen wallet > then nothing to send (decision A on #3504)", () => {
    expect(
      grantRequest(
        {
          ...MEMBER,
          walletFrozen: true,
          walletFrozenAt: "2026-10-20T04:00:00.000Z",
        },
        { pointName: "Quest fix", points: "50" },
      ),
    ).toBeNull();
  });

  // #5325 (founder, 2 Nov 2026): the API refuses a disabled account, which
  // cannot sign in, so the page never sends one.
  it("given a disabled account > then nothing to send (#5325)", () => {
    expect(
      grantRequest(
        { ...MEMBER, status: "disabled" },
        { pointName: "Quest fix", points: "50" },
      ),
    ).toBeNull();
  });

  it("given an active account > then the body, as before (#5325 control)", () => {
    expect(
      grantRequest(
        { ...MEMBER, status: "active" },
        { pointName: "Quest fix", points: "50" },
      ),
    ).toEqual({
      point_name: "Quest fix",
      point_amount: 50,
      user: MEMBER.userId,
    });
  });

  it("given a bad name or bad points > then nothing to send", () => {
    expect(grantRequest(MEMBER, { pointName: "", points: "50" })).toBeNull();
    expect(
      grantRequest(MEMBER, { pointName: "Quest fix", points: "0" }),
    ).toBeNull();
  });
});

describe("isAlreadyGiven: the API's 409 for the same member, name and amount", () => {
  it("given the contract's duplicate words with 409 > then already given", () => {
    expect(
      isAlreadyGiven({
        status: 409,
        data: {
          statusCode: 409,
          message: ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE,
        },
      }),
    ).toBe(true);
  });

  it.each([
    [
      "another 409",
      { status: 409, data: { message: "The points grant was not committed." } },
    ],
    [
      "the words with another status",
      {
        status: 400,
        data: { message: ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE },
      },
    ],
    ["a 409 with no body", { status: 409, data: "" }],
    ["a 409 with no data", { status: 409 }],
    ["a network error", new Error(ADMIN_V2_POINT_GRANT_DUPLICATE_MESSAGE)],
    ["nothing", undefined],
  ])("given %s > then not already given", (_case, error) => {
    expect(isAlreadyGiven(error)).toBe(false);
  });
});

describe("memberWords (D3): the username, else the user ID", () => {
  it("given a username > then the username", () => {
    expect(memberWords(MEMBER)).toBe("somchai.k");
  });

  it("given none > then the user ID, never an email", () => {
    expect(
      memberWords({ ...MEMBER, name: { displayName: null, source: null } }),
    ).toBe(MEMBER.userId);
  });

  it("given a blank username > then the user ID, never an empty name", () => {
    expect(
      memberWords({
        ...MEMBER,
        name: { displayName: "   ", source: "username" },
      }),
    ).toBe(MEMBER.userId);
  });
});

describe("failureKind: was anything written?", () => {
  it.each([400, 401, 403, 404, 409, 422, 429])(
    "given %d > then refused: nothing was added",
    (status) => {
      expect(failureKind({ status, data: { message: "No." } })).toBe("refused");
    },
  );

  it.each([408, 500, 502, 503])("given %d > then unknown", (status) => {
    expect(failureKind({ status, data: {} })).toBe("unknown");
  });

  it("given a network error with no status > then unknown", () => {
    expect(
      failureKind(
        new Error(
          "Couldn't reach the server. Check your connection and try again.",
        ),
      ),
    ).toBe("unknown");
  });
});
