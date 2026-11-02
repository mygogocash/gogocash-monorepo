import { afterEach, describe, expect, it, vi } from "vitest";

import type { FeeCoupon } from "./feeCouponApi";
import {
  FIXTURE_BOUNDED_FEE_COUPON,
  FIXTURE_FEE_COUPONS,
} from "./feeCouponFixtures";
import {
  boundedFeeCouponForm,
  buildFeeCouponEditBody,
  buildFeeCouponSavePayload,
  emptyFeeCouponForm,
  feeCouponNeedsSuperadmin,
  feeCouponRowControls,
  feeCouponStatusWords,
  feeCouponTitle,
  feeCouponToForm,
  feeCouponWriteAccess,
  feeTakesOffWords,
  formCanSave,
  randomFeeCouponCode,
  twelveFreeWithdrawalsForm,
  type FeeCouponForm,
} from "./feeCouponsModel";

describe("fee coupons model", () => {
  it("words full waiver, percent and fixed amounts", () => {
    expect(feeTakesOffWords(FIXTURE_FEE_COUPONS[0]!)).toBe("Full fee waiver");
    expect(feeTakesOffWords(FIXTURE_FEE_COUPONS[1]!)).toBe("50% off the fee");
    expect(feeTakesOffWords(FIXTURE_FEE_COUPONS[2]!)).toMatch(
      /10\.00 THB off the fee/,
    );
  });

  it("shows Made by the system when the name is blank", () => {
    expect(feeCouponTitle(FIXTURE_FEE_COUPONS[3]!)).toEqual({
      title: "Made by the system",
      sub: "SYS001",
    });
  });

  it("keeps the coupon currency on edit, never forces THB", () => {
    const form = feeCouponToForm(FIXTURE_FEE_COUPONS[3]!);
    expect(form.currency).toBe("USD");
    const payload = buildFeeCouponSavePayload(form, {
      editingId: FIXTURE_FEE_COUPONS[3]!._id,
    });
    expect(payload.currency).toBe("USD");
    expect(payload).not.toHaveProperty("code");
  });

  it("12 free withdrawals preset waives with 12 uses", () => {
    const form = twelveFreeWithdrawalsForm("FREEWD12");
    expect(form.name).toBe("12 free withdrawals");
    expect(form.discount_mode).toBe("waive");
    expect(form.usage_per_user).toBe("12");
    expect(formCanSave(form, null, { mayManageElevated: true })).toBe(true);
  });

  it("marks ended and live statuses", () => {
    expect(
      feeCouponStatusWords(FIXTURE_FEE_COUPONS[2]!, new Date("2026-11-01")),
    ).toBe("Ended");
    expect(
      feeCouponStatusWords(FIXTURE_FEE_COUPONS[0]!, new Date("2026-11-01")),
    ).toBe("Live");
  });
});

describe("fee coupons model: Bangkok days and edit bodies (#5157)", () => {
  // 01:30 on 1 Nov 2026 in Bangkok, while the UTC day is still 31 Oct.
  const earlyMorning = new Date("2026-10-31T18:30:00.000Z");
  // Saved on Bangkok days, 01/11/2026 to 30/11/2026.
  const bangkokDays = {
    ...FIXTURE_FEE_COUPONS[1]!,
    start_at: "2026-10-31T17:00:00.000Z",
    end_at: "2026-11-30T16:59:59.999Z",
  };
  // "Half fee" was saved on UTC days (2026-10-01T00:00Z to 2026-12-31T23:59:59Z).
  const halfFee = FIXTURE_FEE_COUPONS[1]!;

  it("a new coupon's boxes default to Bangkok days", () => {
    const form = emptyFeeCouponForm(earlyMorning);
    expect([form.start_at, form.end_at]).toEqual(["2026-11-01", "2026-12-01"]);
  });

  it("the 12 free withdrawals preset starts today and ends 365 days on, Bangkok", () => {
    const form = twelveFreeWithdrawalsForm(
      "FREEWD12",
      new Date("2027-03-31T18:30:00.000Z"),
    );
    expect([form.start_at, form.end_at]).toEqual(["2027-04-01", "2028-03-31"]);
  });

  it("a coupon saved on Bangkok days loads its typed days and saves the same instants", () => {
    const form = feeCouponToForm(bangkokDays);
    expect([form.start_at, form.end_at]).toEqual(["2026-11-01", "2026-11-30"]);
    const payload = buildFeeCouponSavePayload(form, { editingId: null });
    expect([payload.start_at, payload.end_at]).toEqual([
      "2026-10-31T17:00:00.000Z",
      "2026-11-30T16:59:59.999Z",
    ]);
  });

  it("an edit that changes nothing sends nothing", () => {
    const from = feeCouponToForm(halfFee);
    expect(
      buildFeeCouponEditBody({ ...from }, from, halfFee._id),
    ).toStrictEqual({});
  });

  it("a rename of a coupon saved on UTC days sends exactly { name }", () => {
    const from = feeCouponToForm(halfFee);
    expect(
      buildFeeCouponEditBody(
        { ...from, name: "Half fee two" },
        from,
        halfFee._id,
      ),
    ).toStrictEqual({ name: "Half fee two" });
  });

  it("each control sends only its own key", () => {
    const from = feeCouponToForm(halfFee);
    const edit = (change: Partial<FeeCouponForm>) =>
      buildFeeCouponEditBody({ ...from, ...change }, from, halfFee._id);
    expect(edit({ disabled: true })).toStrictEqual({ disabled: true });
    expect(edit({ end_at: "2026-12-31" })).toStrictEqual({
      end_at: "2026-12-31T16:59:59.999Z",
    });
    expect(edit({ start_at: "2026-10-02" })).toStrictEqual({
      start_at: "2026-10-01T17:00:00.000Z",
    });
    expect(edit({ discount_mode: "waive" })).toStrictEqual({
      discount_mode: "waive",
      discount_value: 0,
    });
    expect(edit({ unlimited_quantity: false })).toStrictEqual({
      unlimited_quantity: false,
      quantity: 100,
    });
    expect(edit({ usage_per_user: "3" })).toStrictEqual({ usage_per_user: 3 });
  });

  it("an edit of a USD coupon never sends currency, code or applies_to", () => {
    const usd = FIXTURE_FEE_COUPONS[3]!;
    const from = feeCouponToForm(usd);
    expect(
      buildFeeCouponEditBody({ ...from, name: "Dollar perk" }, from, usd._id),
    ).toStrictEqual({ name: "Dollar perk" });
  });
});

describe("fee coupons model: who may write (#5158)", () => {
  // MT1
  it.each<[string, unknown, boolean, boolean]>([
    ["superadmin", "superadmin", true, true],
    ["super_admin, invited", "super_admin", true, true],
    ["approver", "approver", true, false],
    ["admin, invited", "admin", true, false],
    ["support", "support", false, false],
    ["editor, invited", "editor", false, false],
    ["accountant", "accountant", false, false],
    ["viewer", "viewer", false, false],
    ["a custom role", "marketing-lead", false, false],
    ["no role", undefined, false, false],
    ["an empty role", "", false, false],
  ])("at head office, %s", (_label, apiRole, mayWrite, mayManageElevated) => {
    expect(
      feeCouponWriteAccess({
        apiRole,
        canMutateGlobal: true,
        countrySet: "all",
      }),
    ).toStrictEqual({ mayWrite, mayManageElevated });
  });

  // MT2: every scope kind, and a region with and without the market.
  it.each<[string, boolean, "all" | string[], boolean]>([
    ["head office", true, "all", true],
    ["a region with Thailand", true, ["TH", "VN"], true],
    ["a region without Thailand", true, ["VN", "MY"], false],
    ["a region with no markets", true, [], false],
    ["a country team in Thailand", false, ["TH"], false],
    ["a country team elsewhere", false, ["VN"], false],
  ])("a Super Admin in %s", (_label, canMutateGlobal, countrySet, mayWrite) => {
    expect(
      feeCouponWriteAccess({
        apiRole: "superadmin",
        canMutateGlobal,
        countrySet,
      }),
    ).toStrictEqual({ mayWrite, mayManageElevated: mayWrite });
  });
});

describe("fee coupons model: what needs a Super Admin (#5158)", () => {
  // MT3
  it.each<[string, Parameters<typeof feeCouponNeedsSuperadmin>[0], boolean]>([
    [
      "no limit",
      {
        discount_mode: "percent",
        discount_value: 20,
        unlimited_quantity: true,
      },
      true,
    ],
    [
      "a waiver",
      { discount_mode: "waive", discount_value: 0, unlimited_quantity: false },
      true,
    ],
    [
      "a fixed amount",
      { discount_mode: "fixed", discount_value: 1, unlimited_quantity: false },
      true,
    ],
    [
      "100%",
      {
        discount_mode: "percent",
        discount_value: 100,
        unlimited_quantity: false,
      },
      true,
    ],
    [
      "99.99% with a limit",
      {
        discount_mode: "percent",
        discount_value: 99.99,
        unlimited_quantity: false,
      },
      false,
    ],
  ])("%s", (_label, shape, needs) => {
    expect(feeCouponNeedsSuperadmin(shape)).toBe(needs);
  });

  // MT4
  it("every fixture row needs one; the limited percent row does not", () => {
    expect(
      FIXTURE_FEE_COUPONS.map((row) => feeCouponNeedsSuperadmin(row)),
    ).toEqual([true, true, true, true]);
    expect(feeCouponNeedsSuperadmin(FIXTURE_BOUNDED_FEE_COUPON)).toBe(false);
  });

  // MT5
  it("an Admin's Add form is a limited percent off on Bangkok days, and saves", () => {
    const form = boundedFeeCouponForm(new Date("2026-10-31T18:30:00.000Z"));
    expect(form).toStrictEqual({
      code: "",
      codeSource: "generate",
      name: "",
      discount_mode: "percent",
      discount_value: "10",
      currency: "THB",
      start_at: "2026-11-01",
      end_at: "2026-12-01",
      usage_per_user: "1",
      unlimited_quantity: false,
      quantity: "100",
      disabled: false,
    });
    expect(
      formCanSave({ ...form, name: "Team perk" }, null, {
        mayManageElevated: false,
      }),
    ).toBe(true);
  });
});

describe("fee coupons model: Save refuses what the API refuses (#5158)", () => {
  const ok: FeeCouponForm = {
    code: "",
    codeSource: "generate",
    name: "Team perk",
    discount_mode: "percent",
    discount_value: "10",
    currency: "THB",
    start_at: "2026-11-01",
    end_at: "2026-12-01",
    usage_per_user: "1",
    unlimited_quantity: false,
    quantity: "100",
    disabled: false,
  };
  const admin = { mayManageElevated: false };
  const superAdmin = { mayManageElevated: true };

  // MT6
  it("takes a limited percent off from an Admin", () => {
    expect(formCanSave(ok, null, admin)).toBe(true);
  });

  // MT7
  it.each<[string, Partial<FeeCouponForm>]>([
    ["a percent over 100", { discount_value: "150" }],
    ["an amount with 3 decimals", { discount_value: "10.554" }],
    [
      "a fixed amount with 3 decimals",
      { discount_mode: "fixed", discount_value: "10.554" },
    ],
    ["total uses of 0", { quantity: "0" }],
    ["total uses that are not whole", { quantity: "2.5" }],
    ["no total uses", { quantity: "" }],
    ["uses per member of 0", { usage_per_user: "0" }],
    ["uses per member over 1000", { usage_per_user: "1001" }],
    ["uses per member that are not whole", { usage_per_user: "1.5" }],
    [
      "an end before the start",
      { start_at: "2026-11-02", end_at: "2026-11-01" },
    ],
  ])("refuses %s, from a Super Admin too", (_label, change) => {
    expect(formCanSave({ ...ok, ...change }, null, superAdmin)).toBe(false);
  });

  // MT8
  it.each<[string, Partial<FeeCouponForm>]>([
    ["an amount with 2 decimals", { discount_value: "10.55" }],
    ["a one-day coupon", { start_at: "2026-11-01", end_at: "2026-11-01" }],
    ["uses per member of 1000", { usage_per_user: "1000" }],
    ["100%", { discount_value: "100" }],
    [
      "no limit with the total box empty",
      { unlimited_quantity: true, quantity: "" },
    ],
  ])("takes %s from a Super Admin", (_label, change) => {
    expect(formCanSave({ ...ok, ...change }, null, superAdmin)).toBe(true);
  });

  // MT9
  it.each<[string, Partial<FeeCouponForm>]>([
    ["100%", { discount_value: "100" }],
    ["no limit", { unlimited_quantity: true }],
    ["a fixed amount", { discount_mode: "fixed" }],
    ["a waiver", { discount_mode: "waive" }],
  ])(
    "refuses %s from an Admin, takes it from a Super Admin",
    (_label, change) => {
      expect(formCanSave({ ...ok, ...change }, null, admin)).toBe(false);
      expect(formCanSave({ ...ok, ...change }, null, superAdmin)).toBe(true);
    },
  );
});

describe("fee coupons model: a limited coupon stored without a total (#5158)", () => {
  const noTotal = { ...FIXTURE_BOUNDED_FEE_COUPON, quantity: undefined };
  // 12:00 on 15 Nov 2026 in Bangkok, inside the coupon's window.
  const midMonth = new Date("2026-11-15T05:00:00.000Z");

  // MT10
  it("reads Run out, as the fee engine treats it", () => {
    expect(feeCouponStatusWords(noTotal, midMonth)).toBe("Run out");
    expect(feeCouponStatusWords(FIXTURE_BOUNDED_FEE_COUPON, midMonth)).toBe(
      "Live",
    );
  });

  // MT11
  it("opens with Total uses empty, so a save needs a real total, and 100 is then sent", () => {
    const form = feeCouponToForm(noTotal);
    expect(form.quantity).toBe("");
    expect(formCanSave(form, noTotal._id, { mayManageElevated: true })).toBe(
      false,
    );
    expect(
      buildFeeCouponEditBody({ ...form, quantity: "100" }, form, noTotal._id),
    ).toStrictEqual({ quantity: 100 });
  });

  // MT12
  it("a coupon with no limit still offers 100 when No limit is unticked", () => {
    expect(feeCouponToForm(FIXTURE_FEE_COUPONS[1]!).quantity).toBe("100");
  });
});

describe("fee coupons model: generated codes (#5158)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // MT13
  it("draws each letter from crypto.getRandomValues", () => {
    const draw = vi
      .spyOn(globalThis.crypto, "getRandomValues")
      .mockImplementation((array) => {
        if (array instanceof Uint8Array) array.set([0, 1, 2, 31, 32, 255]);
        return array;
      });
    expect(randomFeeCouponCode()).toBe("GGCABC9A9");
    expect(draw).toHaveBeenCalledTimes(1);
  });

  // MT14
  it("makes GGC and six of the 32 letters, never I or O", () => {
    expect(randomFeeCouponCode()).toMatch(/^GGC[A-HJ-NP-Z2-9]{6}$/);
  });
});

describe("fee coupons model: the row controls (#5216)", () => {
  const SUPER_ADMIN = { mayWrite: true, mayManageElevated: true };
  const ADMIN = { mayWrite: true, mayManageElevated: false };
  const NO_WRITE = { mayWrite: false, mayManageElevated: false };
  const WAIVER = FIXTURE_FEE_COUPONS[0]!;
  const LIMITED = FIXTURE_BOUNDED_FEE_COUPON;
  const off = (row: FeeCoupon): FeeCoupon => ({ ...row, disabled: true });

  // MT15
  it.each<
    [string, typeof ADMIN, FeeCoupon, { mayEdit: boolean; maySwitch: boolean }]
  >([
    [
      "a Super Admin, a waiver that is on",
      SUPER_ADMIN,
      WAIVER,
      { mayEdit: true, maySwitch: true },
    ],
    [
      "a Super Admin, a waiver that is off",
      SUPER_ADMIN,
      off(WAIVER),
      { mayEdit: true, maySwitch: true },
    ],
    [
      "an Admin, a waiver that is on",
      ADMIN,
      WAIVER,
      { mayEdit: false, maySwitch: true },
    ],
    [
      "an Admin, a waiver that is off",
      ADMIN,
      off(WAIVER),
      { mayEdit: false, maySwitch: false },
    ],
    [
      "an Admin, the limited percent that is on",
      ADMIN,
      LIMITED,
      { mayEdit: true, maySwitch: true },
    ],
    [
      "an Admin, the limited percent that is off",
      ADMIN,
      off(LIMITED),
      { mayEdit: true, maySwitch: true },
    ],
    [
      "no write, a waiver that is on",
      NO_WRITE,
      WAIVER,
      { mayEdit: false, maySwitch: false },
    ],
    [
      "no write, the limited percent that is on",
      NO_WRITE,
      LIMITED,
      { mayEdit: false, maySwitch: false },
    ],
    [
      "no write, the limited percent that is off",
      NO_WRITE,
      off(LIMITED),
      { mayEdit: false, maySwitch: false },
    ],
  ])("%s", (_label, access, row, controls) => {
    expect(feeCouponRowControls(access, row)).toStrictEqual(controls);
  });

  // MT16
  it("an Admin may switch off every kind only a Super Admin may save, and switch none of them on", () => {
    const elevated: FeeCoupon[] = [
      ...FIXTURE_FEE_COUPONS,
      { ...LIMITED, discount_value: 100 },
      { ...LIMITED, discount_mode: "fixed", discount_value: 5 },
      { ...LIMITED, discount_mode: "waive", discount_value: 0 },
    ];
    expect(elevated.map((row) => feeCouponNeedsSuperadmin(row))).toEqual(
      elevated.map(() => true),
    );
    expect(elevated.map((row) => feeCouponRowControls(ADMIN, row))).toEqual(
      elevated.map(() => ({ mayEdit: false, maySwitch: true })),
    );
    expect(
      elevated.map((row) => feeCouponRowControls(ADMIN, off(row))),
    ).toEqual(elevated.map(() => ({ mayEdit: false, maySwitch: false })));
  });
});
