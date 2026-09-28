import { createElement } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { GoGoPassSubscriptionStatusResponse } from "@mobile/api/billingTypes";

/*
 * The upsell moments read the same app-chrome gate as /membership: a settled
 * answer that is only the compiled default ("live") is not a market saying
 * GoGoPass is on, so no prospect row may show on it.
 */

const { chromeAnswer, statusHook } = vi.hoisted(() => ({
  chromeAnswer: vi.fn(),
  statusHook: vi.fn(),
}));
vi.mock("@mobile/billing/useGoGoPassChromeAnswer", () => ({
  useGoGoPassChromeAnswer: chromeAnswer,
}));
vi.mock("@mobile/screens/v2/me/useMeGoGoPassStatus", () => ({
  useMeGoGoPassStatus: statusHook,
}));

import { resolveAppChrome } from "@gogocash/contracts";
import { useGoGoPassUpsellAudience } from "@mobile/billing/upsell/useGoGoPassUpsellAudience";
import type { GoGoPassUpsellAudience } from "@mobile/billing/upsell/gogoPassUpsellModel";

const PROSPECT: GoGoPassSubscriptionStatusResponse = {
  allowedProductIds: ["gogopass_monthly_thb_v2"],
  appUserId: "57f417c0-61a5-4d02-b699-8d17512c1c45",
  benefits: {
    active: false,
    questBoostPercent: 20,
    ratingBoostPercent: 20,
    withdrawFeeWaiverCapThb: 20,
    withdrawFeeWaiversPerMonth: 2,
  },
  enabled: true,
  enrollment: { enrollmentOpen: true, maxMembers: 100 },
  entitlementId: "gogopass",
  isActive: false,
  status: "none",
};

let seen: GoGoPassUpsellAudience | null = null;
function Probe() {
  seen = useGoGoPassUpsellAudience();
  return null;
}

beforeEach(() => {
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS", "1");
  vi.stubEnv("EXPO_PUBLIC_ENABLE_GOGOPASS_UPSELL", "1");
  seen = null;
  statusHook.mockImplementation((visible: boolean) =>
    visible
      ? { data: PROSPECT, refetch: vi.fn(async () => undefined), state: "ready" }
      : { data: null, refetch: vi.fn(async () => undefined), state: "idle" },
  );
});

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
});

describe("useGoGoPassUpsellAudience > app-chrome answer", () => {
  it("no market answer (failed fetch, no last good): hidden, and no status read", () => {
    // The session chrome would settle on the compiled default here: "live".
    expect(resolveAppChrome([], "TH").features.gogopass).toBe("live");
    chromeAnswer.mockReturnValue({ gogopass: null, settled: true });
    render(createElement(Probe));
    expect(seen).toEqual({ kind: "hidden" });
    expect(statusHook).toHaveBeenLastCalledWith(false);
  });

  it("not settled yet: hidden", () => {
    chromeAnswer.mockReturnValue({ gogopass: null, settled: false });
    render(createElement(Probe));
    expect(seen).toEqual({ kind: "hidden" });
  });

  it("the market answered live: an admitted non-member is a prospect", () => {
    chromeAnswer.mockReturnValue({ gogopass: "live", settled: true });
    render(createElement(Probe));
    expect(seen?.kind).toBe("prospect");
  });

  it("the market answered hidden: hidden", () => {
    chromeAnswer.mockReturnValue({ gogopass: "hidden", settled: true });
    render(createElement(Probe));
    expect(seen).toEqual({ kind: "hidden" });
  });
});
