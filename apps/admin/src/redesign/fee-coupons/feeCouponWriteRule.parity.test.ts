/**
 * #5158: the withdraw fee coupons page offers a write only to the admins the
 * API takes it from (`feeCouponWriteAccess` and `feeCouponNeedsSuperadmin` in
 * feeCouponsModel.ts). This reads the API service and pins each rule those
 * two copy, at the method that applies it. If a test here fails, the API rule
 * moved: move the page rule with it. #5216: `feeCouponRowControls` offers
 * Switch off to every writer because the API skips the Super Admin rule for
 * a write that only switches a coupon off (RT4).
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../..",
);
const SERVICE = readFileSync(
  resolve(
    REPO_ROOT,
    "apps/api/src/admin/withdraw-fee-coupons/withdraw-fee-coupons.service.ts",
  ),
  "utf8",
);

function count(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

/** A class member's text: its signature, found once, to its closing brace. */
function member(signature: string): string {
  expect(count(SERVICE, signature), signature).toBe(1);
  const from = SERVICE.indexOf(signature);
  const end = SERVICE.indexOf("\n  }\n", from);
  expect(end, `${signature} closes`).toBeGreaterThan(from);
  return SERVICE.slice(from, end);
}

/** Its lines, trimmed, blank lines dropped. */
function lines(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

const WRITES = ["async create(", "async update("];

describe("fee coupon write rule, as the API applies it (#5158)", () => {
  // RT1
  it("rank: create and update refuse any role below approver, by built-in rank", () => {
    expect(lines(member("private assertCanMutateCoupons("))).toEqual([
      "private assertCanMutateCoupons(actor: AdminActor): void {",
      "if (!roleHasAccess(actor.role, 'approver')) {",
      "throw new ForbiddenException(",
      `"You don't have permission to manage withdraw fee coupons.",`,
      ");",
      "}",
    ]);
    for (const write of WRITES) {
      expect(
        count(member(write), "this.assertCanMutateCoupons(actor);"),
        write,
      ).toBe(1);
    }
  });

  // RT2
  it("privilege: a waiver, a fixed amount, no limit and 100% need a superadmin, on create and update", () => {
    expect(lines(member("private isElevatedCouponPrivilege("))).toEqual([
      "private isElevatedCouponPrivilege(shape: CouponPrivilegeShape): boolean {",
      "if (shape.unlimited_quantity) return true;",
      "if (shape.discount_mode === 'waive') return true;",
      "if (shape.discount_mode === 'fixed') return true;",
      "if (shape.discount_mode === 'percent' && shape.discount_value >= 100) {",
      "return true;",
      "}",
      "return false;",
    ]);
    const privilege = member("private assertActorMayManagePrivilege(");
    expect(
      count(privilege, "if (roleHasAccess(actor.role, 'superadmin')) {"),
    ).toBe(1);
    expect(
      count(privilege, "if (this.isElevatedCouponPrivilege(shape)) {"),
    ).toBe(1);
    for (const write of WRITES) {
      expect(
        count(member(write), "this.assertActorMayManagePrivilege(actor, {"),
        write,
      ).toBe(1);
    }
  });

  // RT3
  it("scope: create and update refuse a country team and markets without Thailand", () => {
    expect(count(SERVICE, "const FEE_COUPON_MARKET = 'TH';")).toBe(1);
    for (const write of WRITES) {
      const body = member(write);
      expect(count(body, "assertCanMutateGlobal(access);"), write).toBe(1);
      expect(
        count(body, "assertInScope([FEE_COUPON_MARKET], access.countrySet);"),
        write,
      ).toBe(1);
    }
  });

  // RT4
  it("switch off: only a write whose one key is disabled: true skips the Super Admin rule, on update only (#5216)", () => {
    expect(lines(member("private isSwitchOffOnly("))).toEqual([
      "private isSwitchOffOnly(dto: UpdateWithdrawFeeCouponDto): boolean {",
      "if (dto.disabled !== true) return false;",
      "return Object.entries(dto).every(",
      "([key, value]) => key === 'disabled' || value === undefined,",
      ");",
    ]);
    expect(count(SERVICE, "isSwitchOffOnly(")).toBe(2);
    expect(count(member("async create("), "isSwitchOffOnly(")).toBe(0);
    const update = lines(member("async update("));
    const gate = "if (!this.isSwitchOffOnly(dto)) {";
    expect(update.filter((line) => line === gate)).toHaveLength(1);
    const at = update.indexOf(gate);
    expect(update.slice(at, at + 9)).toEqual([
      gate,
      "this.assertActorMayManagePrivilege(actor, {",
      "discount_mode: discountMode,",
      "discount_value:",
      "discountMode === 'waive' ? 0 : Number(discountValue ?? 0),",
      "unlimited_quantity: nextUnlimited,",
      "});",
      "}",
      "if (dto.start_at || dto.end_at) {",
    ]);
  });
});
