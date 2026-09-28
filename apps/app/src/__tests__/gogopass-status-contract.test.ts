import { readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import {
  GOGOPASS_ADMISSION_REASONS,
  GOGOPASS_PURCHASE_BLOCKED_REASONS,
  isGoGoPassSubscriptionStatus,
  normalizeGoGoPassPeriodType,
  normalizeGoGoPassStore,
  parseGoGoPassSubscriptionStatus,
  resolveGoGoPassPlanChangeScope,
  toLegacyGoGoPassPurchaseBlockedReason,
} from "@gogocash/contracts";
import * as appBillingTypes from "../api/billingTypes";

const enabledStatus = {
  allowedProductIds: ["gogopass_monthly_thb_v2", "gogopass_annual_thb_v2"],
  appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
  enabled: true,
  entitlementId: "gogopass",
  isActive: true,
  status: "active",
} as const;

const appSrc = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function appSourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      return name === "__tests__" || name === "__typetests__" ? [] : appSourceFiles(path);
    }
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

describe("GoGoPass status contract: shared source of truth", () => {
  it("given a live status read > then app code uses the tolerant parser, never the strict guard", () => {
    // The strict guard rejects the whole status for a vocabulary a newer
    // server adds; only the re-export module may name it.
    const offenders = appSourceFiles(appSrc)
      .filter((file) => relative(appSrc, file) !== join("api", "billingTypes.ts"))
      .filter((file) => readFileSync(file, "utf8").includes("isGoGoPassSubscriptionStatus"))
      .map((file) => relative(appSrc, file));
    expect(offenders).toEqual([]);
  });

  it("given the app billing module > then it re-exports the shared guard rather than a private copy", () => {
    expect(appBillingTypes.isGoGoPassSubscriptionStatus).toBe(
      isGoGoPassSubscriptionStatus,
    );
  });

  it("given every A1 field populated > then the guard accepts it", () => {
    expect(
      isGoGoPassSubscriptionStatus({
        ...enabledStatus,
        admissionReason: "pilot_capacity_reached",
        billingIssue: false,
        periodType: "trial",
        planChange: {
          allowed: false,
          effectiveAt: "2026-10-01T00:00:00.000Z",
          pendingProductId: "gogopass_monthly_thb_v2",
        },
        purchaseBlockedReason: "pilot_capacity_reached",
        store: "play_store",
        willRenew: true,
      }),
    ).toBe(true);
  });

  it.each([
    ["period type", { periodType: "lifetime" }],
    ["billing issue flag", { billingIssue: "yes" }],
    ["admission reason", { admissionReason: "vip_only" }],
    ["plan change", { planChange: { allowed: "yes" } }],
    [
      "plan change without an effective date",
      {
        planChange: {
          allowed: false,
          pendingProductId: "gogopass_monthly_thb_v2",
        },
      },
    ],
    [
      "plan change with a bad effective date",
      {
        planChange: {
          allowed: false,
          effectiveAt: "soon",
          pendingProductId: "gogopass_monthly_thb_v2",
        },
      },
    ],
    ["plan change as an array", { planChange: [] }],
  ])(
    "given a malformed %s > then the strict guard rejects",
    (_label, fields) => {
      expect(
        isGoGoPassSubscriptionStatus({ ...enabledStatus, ...fields }),
      ).toBe(false);
    },
  );
});

describe("GoGoPass status contract: deployed-binary compatibility", () => {
  it("given the legacy purchase blockers > then the frozen set is exactly what shipped binaries accept", () => {
    // Binaries in the field reject the WHOLE payload for any other value.
    // Growing this list is a breaking wire change; add to
    // GOGOPASS_ADMISSION_REASONS instead.
    expect([...GOGOPASS_PURCHASE_BLOCKED_REASONS].sort()).toEqual([
      "manual_membership_conflict",
      "pilot_capacity_reached",
      "pilot_not_invited",
      "purchase_not_open",
      "purchase_reconciliation_pending",
      "quest_incompatible",
      "tier_unavailable",
    ]);
  });

  it("given every admission reason > then it projects onto a legacy code shipped binaries accept", () => {
    for (const reason of GOGOPASS_ADMISSION_REASONS) {
      expect(GOGOPASS_PURCHASE_BLOCKED_REASONS).toContain(
        toLegacyGoGoPassPurchaseBlockedReason(reason),
      );
    }
  });

  it("given a pilot reason > then the legacy projection is the identity", () => {
    for (const reason of GOGOPASS_PURCHASE_BLOCKED_REASONS) {
      expect(toLegacyGoGoPassPurchaseBlockedReason(reason)).toBe(reason);
    }
  });

  it.each([
    "already_active_other_store",
    "not_in_region",
    "sales_closed",
    "terms_required",
    "unavailable",
  ] as const)(
    "given the public-admission reason %s > then old binaries see the generic unavailable state, never capacity or a launch date",
    (reason) => {
      expect(toLegacyGoGoPassPurchaseBlockedReason(reason)).toBe(
        "tier_unavailable",
      );
    },
  );

  it("given enrollment.reason > then only the value shipped binaries accept passes", () => {
    expect(
      isGoGoPassSubscriptionStatus({
        ...enabledStatus,
        enrollment: {
          enrollmentOpen: false,
          maxMembers: 100,
          reason: "pilot_not_invited",
        },
      }),
    ).toBe(false);
  });

  it("given a pre-A1 server payload > then the new guard still accepts it", () => {
    expect(
      isGoGoPassSubscriptionStatus({
        ...enabledStatus,
        enrollment: {
          enrollmentOpen: false,
          maxMembers: 100,
          reason: "pilot_capacity_reached",
        },
        purchaseBlockedReason: "quest_incompatible",
        store: "rc_billing",
      }),
    ).toBe(true);
  });
});

describe("parseGoGoPassSubscriptionStatus", () => {
  it("given a valid payload > then it returns an equal copy", () => {
    const payload = {
      ...enabledStatus,
      periodType: "normal",
      store: "app_store",
    };
    const parsed = parseGoGoPassSubscriptionStatus(payload);
    expect(parsed).toEqual(payload);
    expect(parsed).not.toBe(payload);
  });

  it("given an admission reason this binary does not know > then it fails closed to unavailable instead of rejecting the payload", () => {
    expect(
      parseGoGoPassSubscriptionStatus({
        ...enabledStatus,
        admissionReason: "kyc_required",
        isActive: false,
        purchaseBlockedReason: "tier_unavailable",
        status: "none",
      }),
    ).toMatchObject({
      admissionReason: "unavailable",
      purchaseBlockedReason: "tier_unavailable",
    });
  });

  it("given a period type this binary does not know > then the field is dropped, not guessed", () => {
    const parsed = parseGoGoPassSubscriptionStatus({
      ...enabledStatus,
      periodType: "prepaid_plus",
    });
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("periodType");
  });

  it("given a malformed plan change > then it is dropped so no in-app change is offered", () => {
    const parsed = parseGoGoPassSubscriptionStatus({
      ...enabledStatus,
      planChange: { allowed: "yes" },
    });
    expect(parsed).not.toBeNull();
    expect(parsed).not.toHaveProperty("planChange");
  });

  it.each([
    ["an unsafe management URL", { managementUrl: "javascript:alert(1)" }],
    ["a missing app user id", { appUserId: undefined }],
    ["an empty product allowlist", { allowedProductIds: [] }],
    ["an unknown legacy blocker", { purchaseBlockedReason: "vip_only" }],
    ["a non-boolean billing issue flag", { billingIssue: "yes" }],
  ])("given %s > then it still rejects", (_label, fields) => {
    expect(
      parseGoGoPassSubscriptionStatus({ ...enabledStatus, ...fields }),
    ).toBeNull();
  });

  it.each([null, [], "active", 49])(
    "given %j > then it returns null",
    (payload) => {
      expect(parseGoGoPassSubscriptionStatus(payload)).toBeNull();
    },
  );
});

describe("normalizeGoGoPassStore", () => {
  it.each([
    ["app_store", "app_store"],
    ["mac_app_store", "app_store"],
    [" PLAY_STORE ", "play_store"],
    ["rc_billing", "web"],
    ["stripe", "web"],
    ["promotional", "promotional"],
    ["amazon", "other"],
  ])("given %j > then %s", (raw, expected) => {
    expect(normalizeGoGoPassStore(raw)).toBe(expected);
  });

  it.each([undefined, null, "", "  ", 49])(
    "given %j > then undefined",
    (raw) => {
      expect(normalizeGoGoPassStore(raw)).toBeUndefined();
    },
  );
});

describe("normalizeGoGoPassPeriodType", () => {
  it.each([
    ["trial", "trial"],
    ["INTRO", "intro"],
    ["normal", "normal"],
    ["prepaid", "normal"],
  ])("given %j > then %s", (raw, expected) => {
    expect(normalizeGoGoPassPeriodType(raw)).toBe(expected);
  });

  it.each([undefined, null, "", "lifetime", 1])(
    "given %j > then undefined",
    (raw) => {
      expect(normalizeGoGoPassPeriodType(raw)).toBeUndefined();
    },
  );
});

describe("resolveGoGoPassPlanChangeScope", () => {
  it.each([
    ["app_store", "ios", "this_store"],
    ["app_store", "android", "other_store"],
    ["app_store", "web", "other_store"],
    ["play_store", "android", "this_store"],
    ["play_store", "ios", "other_store"],
    ["play_store", "web", "other_store"],
    ["rc_billing", "ios", "web"],
    ["stripe", "android", "web"],
    ["rc_billing", "web", "web"],
  ] as const)(
    "given a %s subscription on %s > then %s",
    (store, platform, scope) => {
      expect(resolveGoGoPassPlanChangeScope(store, platform)).toBe(scope);
    },
  );

  it.each([undefined, "promotional", "amazon"])(
    "given %j > then there is no self-serve scope",
    (store) => {
      expect(resolveGoGoPassPlanChangeScope(store, "ios")).toBeNull();
    },
  );
});
