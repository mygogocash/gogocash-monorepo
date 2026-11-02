import {
  ADMIN_V2_POINT_GRANT_MAX_POINTS,
  ADMIN_V2_POINT_GRANT_NAME_MAX_LENGTH,
  type AdminV2MemberLookupHit,
} from "@gogocash/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  canGivePoints,
  failureKind,
  giveLabel,
  grantKeyFor,
  grantRequest,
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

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
    expect(canGivePoints(role, apiRole, false)).toBe(expected);
  });

  // WITHDRAW_APPROVAL_ACCOUNTANT_ONLY=1 admits every withdraw:approve holder,
  // custom roles too (roles.guard.ts decideMoneyApproval). With the switch off
  // the API refuses that holder, and the 403 shows in its own words.
  it("given a custom role holding withdraw:approve > then the form", () => {
    expect(canGivePoints("finance_ops", "finance_ops", true)).toBe(true);
  });

  it("given a custom role without withdraw:approve > then the rule", () => {
    expect(canGivePoints("finance_ops", "finance_ops", false)).toBe(false);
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

  // L4 (review round 1): the API gives to a disabled account (#5124 refuses a
  // frozen wallet and a closed account only), so the page does too; the
  // lookup shows the Disabled pill and "This account is disabled." first.
  it("given a disabled account > then the body, as the API allows it", () => {
    expect(
      grantRequest(
        { ...MEMBER, status: "disabled" },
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

describe("grantKeyFor: one Idempotency-Key per form, the same in every tab", () => {
  const body = {
    point_name: "Quest fix",
    point_amount: 50,
    user: MEMBER.userId,
  };
  // SHA-256 of JSON.stringify(["665f0c0ffee00000000000a1","Quest fix",50]).
  // Pinned: a changed recipe would let a grant sent before a deploy land
  // again after it.
  const KNOWN_KEY =
    "give-points:v1:e30680c8d6ef8828db252e1302b83b9e847ab8ff9ce9b8be4340a1b7e96f3470";

  it("given a form > then the key is a hash of the member, name and amount", async () => {
    await expect(grantKeyFor(body)).resolves.toBe(KNOWN_KEY);
  });

  it("given the same form twice > then the same key, so a retry gives once", async () => {
    const first = await grantKeyFor(body);
    await expect(grantKeyFor({ ...body })).resolves.toBe(first);
  });

  it("given a reload, a second tab or a second admin > then the same key (M1)", async () => {
    const first = await grantKeyFor(body);
    vi.resetModules();
    const fresh = await import("./givePointsModel");
    await expect(fresh.grantKeyFor({ ...body })).resolves.toBe(first);
  });

  it("given the member ID in capitals > then the API's member, the same key", async () => {
    await expect(
      grantKeyFor({ ...body, user: MEMBER.userId.toUpperCase() }),
    ).resolves.toBe(KNOWN_KEY);
  });

  it("given another member, name or amount > then a new key", async () => {
    const first = await grantKeyFor(body);
    await expect(
      grantKeyFor({ ...body, user: "665f0c0ffee00000000000a2" }),
    ).resolves.not.toBe(first);
    await expect(
      grantKeyFor({ ...body, point_name: "Quest fix 2" }),
    ).resolves.not.toBe(first);
    await expect(grantKeyFor({ ...body, point_amount: 51 })).resolves.not.toBe(
      first,
    );
  });

  it("given a key > then it passes the API's header rule", async () => {
    const key = await grantKeyFor(body);
    expect(key).toMatch(/^give-points:v1:[0-9a-f]{64}$/);
    expect(key).toMatch(/^[A-Za-z0-9._:-]+$/);
    expect(key.length).toBeLessThanOrEqual(128);
  });

  it("given a browser with no Web Crypto > then it refuses rather than send a weak key", async () => {
    vi.stubGlobal("crypto", {});
    await expect(grantKeyFor(body)).rejects.toThrow();
  });

  it("given a digest that fails > then it refuses", async () => {
    vi.spyOn(crypto.subtle, "digest").mockRejectedValue(
      new Error("not available"),
    );
    await expect(grantKeyFor(body)).rejects.toThrow();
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
