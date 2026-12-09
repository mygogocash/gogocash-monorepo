/**
 * Fixture-only brand-coupon "Record a use" for Admin mock mode (#4237).
 * POST /offer/coupons/:id/redemptions — one module, one hook in mockApiCore
 * (the #4426 pattern). Insights GET stays in mockApiCore and reads this store
 * so a recorded use shows on board 1B.
 *
 * Marketing coupons only. Never touches withdraw-fee coupons (#4238) or
 * apps/api/src/withdraw/*.
 */

import { mockCoupons } from "@/app/api/mock/data";

type Input = {
  method: string;
  path: string[];
  searchParams: URLSearchParams;
  body: unknown | undefined;
};
type Reply = { status: number; body: unknown };

export type MockCouponRedemption = {
  id: string;
  referenceId: string;
  status: "redeemed";
  usedAt: string;
};

const SAFE_REF = /^[A-Za-z0-9._:-]+$/;
const store = new Map<string, MockCouponRedemption[]>();

function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

/**
 * Redemptions already recorded for a coupon in this mock process, newest
 * first, as the API lists them (`listRedemptions`: `occurred_at` then id,
 * both descending). The store keeps them in the order recorded, so among
 * equal times the later one comes first.
 */
export function listMockCouponRedemptions(
  couponId: string,
): MockCouponRedemption[] {
  const newestFirst = [...(store.get(couponId) ?? [])]
    .reverse()
    .sort((a, b) => Date.parse(b.usedAt) - Date.parse(a.usedAt));
  return copy(newestFirst);
}

/** Test helper: wipe recorded uses between suites. */
export function resetMockCouponRedemptions(): void {
  store.clear();
}

function parseBody(body: unknown): {
  referenceId: string;
  occurredAt: string;
} | null {
  if (body == null || typeof body !== "object") return null;
  const raw = body as { referenceId?: unknown; occurredAt?: unknown };
  if (typeof raw.referenceId !== "string") return null;
  const referenceId = raw.referenceId.trim();
  if (referenceId.length < 3 || referenceId.length > 128) return null;
  if (!SAFE_REF.test(referenceId)) return null;
  const occurredAt =
    typeof raw.occurredAt === "string" && raw.occurredAt.trim()
      ? raw.occurredAt.trim()
      : new Date().toISOString();
  if (Number.isNaN(Date.parse(occurredAt))) return null;
  return { referenceId, occurredAt };
}

/**
 * Answers POST /offer/coupons/:couponId/redemptions. Idempotent on
 * referenceId for the same coupon, as the API (`recordRedemptionOnce`): a new
 * one is `{ recorded: true }`, a repeat `{ recorded: false }`, both 201 (a
 * Nest `@Post` with no `@HttpCode`). Returns null for every other route.
 */
export function tryMockCouponRedemptionsRequest(input: Input): Reply | null {
  const { path } = input;
  if (
    path.length !== 4 ||
    path[0] !== "offer" ||
    path[1] !== "coupons" ||
    path[3] !== "redemptions"
  ) {
    return null;
  }
  if (input.method.toUpperCase() !== "POST") return null;

  const couponId = path[2] ?? "";
  const coupon = mockCoupons.find((row) => row._id === couponId);
  if (!coupon) {
    return { status: 404, body: { message: "Coupon not found." } };
  }

  const parsed = parseBody(input.body);
  if (!parsed) {
    return {
      status: 400,
      body: {
        message:
          "referenceId must be 3–128 characters of letters, numbers, . _ : -; occurredAt must be ISO-8601 when set.",
      },
    };
  }

  const existing = store.get(couponId) ?? [];
  const duplicate = existing.find(
    (row) => row.referenceId === parsed.referenceId,
  );
  // The API answers a repeat with 201 and `recorded: false`: nothing added.
  if (duplicate) {
    return { status: 201, body: { recorded: false } };
  }

  const next: MockCouponRedemption = {
    id: `red-${couponId}-${existing.length + 1}`,
    referenceId: parsed.referenceId,
    status: "redeemed",
    usedAt: parsed.occurredAt,
  };
  store.set(couponId, [...existing, next]);
  return { status: 201, body: { recorded: true } };
}
