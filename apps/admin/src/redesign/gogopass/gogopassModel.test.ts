import { describe, expect, it } from "vitest";

import type { AdminFeatureKey } from "@/types/adminModules";

import { formatDateTimeLine } from "../format";
import { FIXTURE_GOGOPASS_SUMMARY } from "./gogopassFixtures";
import {
  GOGOPASS_STATUS_OPTIONS,
  gogopassBenefitLines,
  gogopassMembersQuery,
  gogopassRenewsWords,
  gogopassStatusPill,
  gogopassStatusWords,
  gogopassStoreWords,
  gogopassSwitch,
  isRouteNotLive,
} from "./gogopassModel";

const GOGOPASS = "gogopass" as AdminFeatureKey;

function feature(enabled: boolean, label = "GoGoPass purchases") {
  return { key: GOGOPASS, label, enabled, whenOff: "" };
}

describe("gogopassModel (#4214)", () => {
  it("says each of the 5 statuses in words, kit words where the kit names them", () => {
    expect(gogopassStatusPill("active")).toEqual({ status: "Active" });
    expect(gogopassStatusPill("expired")).toEqual({ status: "Expired" });
    expect(gogopassStatusPill("billing_issue")).toEqual({
      status: "Payment failed",
    });
    expect(gogopassStatusPill("cancelled")).toEqual({
      label: "Cancelled",
      tone: "neutral",
    });
    expect(gogopassStatusPill("grace_period")).toEqual({
      label: "Grace period",
      tone: "warning",
    });
    expect(gogopassStatusWords("billing_issue")).toBe("Payment failed");
    expect(gogopassStatusWords("grace_period")).toBe("Grace period");
    // Outside the contract's list: never the raw value.
    expect(gogopassStatusPill("paused")).toEqual({
      label: "Unknown",
      tone: "neutral",
    });
  });

  it("says each of the 8 stores in words", () => {
    expect(gogopassStoreWords("app_store")).toBe("App Store");
    expect(gogopassStoreWords("mac_app_store")).toBe("App Store");
    expect(gogopassStoreWords("play_store")).toBe("Google Play");
    expect(gogopassStoreWords("stripe")).toBe("Stripe");
    expect(gogopassStoreWords("rc_billing")).toBe("Web");
    expect(gogopassStoreWords("amazon")).toBe("Amazon");
    expect(gogopassStoreWords("promotional")).toBe("Promotional");
    expect(gogopassStoreWords("unknown")).toBe("Unknown");
    expect(gogopassStoreWords("something_new")).toBe("Unknown");
  });

  it("offers All statuses first, then every status in words", () => {
    expect(GOGOPASS_STATUS_OPTIONS).toEqual([
      { value: "", label: "All statuses" },
      { value: "active", label: "Active" },
      { value: "billing_issue", label: "Payment failed" },
      { value: "cancelled", label: "Cancelled" },
      { value: "expired", label: "Expired" },
      { value: "grace_period", label: "Grace period" },
    ]);
  });

  describe("the switch decision (1C)", () => {
    it("loading while the switch read is pending", () => {
      expect(gogopassSwitch({ isPending: true, isError: false })).toEqual({
        state: "loading",
      });
    });

    it("error when the switch read failed with nothing read", () => {
      expect(gogopassSwitch({ isPending: false, isError: true })).toEqual({
        state: "error",
      });
    });

    it("off with the server's label when gogopass is reported off", () => {
      expect(
        gogopassSwitch({
          isPending: false,
          isError: false,
          data: [feature(false)],
        }),
      ).toEqual({ state: "off", label: "GoGoPass purchases" });
    });

    it("off when the key is missing (an older API), never on", () => {
      expect(
        gogopassSwitch({ isPending: false, isError: false, data: [] }),
      ).toEqual({ state: "off", label: "GoGoPass purchases" });
    });

    it("on only when gogopass is reported enabled: true", () => {
      expect(
        gogopassSwitch({
          isPending: false,
          isError: false,
          data: [feature(true)],
        }),
      ).toEqual({ state: "on" });
    });
  });

  it("builds the list query: q trimmed and left out when empty, status left out for All, limit 25", () => {
    expect(
      gogopassMembersQuery({ search: "", status: "", page: 1 }),
    ).toStrictEqual({ page: 1, limit: 25 });
    expect(
      gogopassMembersQuery({
        search: "  somchai  ",
        status: "active",
        page: 3,
      }),
    ).toStrictEqual({ q: "somchai", status: "active", page: 3, limit: 25 });
    expect(
      gogopassMembersQuery({ search: "   ", status: "cancelled", page: 1 }),
    ).toStrictEqual({ status: "cancelled", page: 1, limit: 25 });
  });

  it("says when a membership renews", () => {
    expect(
      gogopassRenewsWords({ renewalsRecorded: false, renewsAt: null }),
    ).toBe("Not recorded yet");
    expect(
      gogopassRenewsWords({
        renewalsRecorded: false,
        renewsAt: "2027-01-15T00:00:00.000Z",
      }),
    ).toBe("Not recorded yet");
    expect(
      gogopassRenewsWords({
        renewalsRecorded: true,
        renewsAt: "2027-01-15T00:00:00.000Z",
      }),
    ).toBe(formatDateTimeLine("2027-01-15T00:00:00.000Z"));
    expect(
      gogopassRenewsWords({ renewalsRecorded: true, renewsAt: null }),
    ).toBe("Will not renew");
  });

  it("writes what a member gets from the server's benefits", () => {
    expect(gogopassBenefitLines(FIXTURE_GOGOPASS_SUMMARY.benefits)).toEqual({
      quest: "20% more Quest points",
      withdrawals: "2 free withdrawals a month, up to 20.00 THB each",
    });
    expect(
      gogopassBenefitLines({
        questBoostPercent: 15,
        freeWithdrawalsPerMonth: 1,
        waiverCap: { amount: 12.5, currency: "THB" },
      }),
    ).toEqual({
      quest: "15% more Quest points",
      withdrawals: "1 free withdrawal a month, up to 12.50 THB",
    });
  });

  it("reads a 404 as a route that is not live yet", () => {
    expect(isRouteNotLive({ status: 404, data: {} })).toBe(true);
    expect(isRouteNotLive({ status: 500, data: {} })).toBe(false);
    expect(isRouteNotLive(new Error("Network"))).toBe(false);
    expect(isRouteNotLive(null)).toBe(false);
  });
});
