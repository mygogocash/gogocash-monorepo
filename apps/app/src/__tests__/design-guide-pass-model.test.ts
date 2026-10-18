import { describe, expect, it } from "vitest";

import { translateCopy } from "@mobile/i18n/messages";
import { passErrorLine, passNotice, passShowsStatusCheck } from "@mobile/screens/guide/pass/passGuideModel";

/* GoGoPass in the design guide (owner, 2026-10-18): today's states in today's words, read in Thai too. */
const billing = (over: Partial<Parameters<typeof passNotice>[0]> = {}) => ({ errorCode: null, phase: "ready", unavailableReason: null, ...over }) as Parameters<typeof passNotice>[0];

describe("GoGoPass guide · notice", () => {
  it("active > given benefits ready or paused > says it is active and which", () => {
    expect(passNotice(billing(), true, true)).toEqual({ body: "Your GoGoPass benefits are ready.", title: "GoGoPass is active", tone: "active" });
    expect(passNotice(billing(), true, false)?.body).toMatch(/^Benefits are paused/);
  });

  it("not active > given each reason checkout is unavailable > today's line for it; none > no notice", () => {
    expect(passNotice(billing(), false, false)).toBeNull();
    expect(passNotice(billing({ unavailableReason: "pilot_closed" }), false, false)?.body).toBe("Pilot enrollment is currently full.");
    expect(passNotice(billing({ unavailableReason: "status_loading" }), false, false)?.body).toBe("Checking your GoGoPass status…");
    expect(passNotice(billing({ unavailableReason: "operation_in_progress" }), false, false)?.body).toBe("Finishing your current membership action…");
    expect(passNotice(billing({ unavailableReason: "launch_scheduled" }), false, false)?.body).toMatch(/^GoGoPass enrollment opens/);
    expect(passNotice(billing({ unavailableReason: "no_api_key" as never }), false, false)?.body).toBe("Online checkout isn't available right now. Please try again later.");
  });

  it("errors and status check > given each error > today's line; the status check where today's page offers it", () => {
    expect(passErrorLine(null)).toBeNull();
    expect(passErrorLine("purchase_cancelled")).toMatch(/^Purchase was cancelled/);
    expect(passErrorLine("status_error")).toMatch(/^We couldn't check your GoGoPass status/);
    expect(passErrorLine("anything_else" as never)).toBe("Could not start GoGoPass checkout. Please try again.");
    expect(passShowsStatusCheck(billing({ phase: "error" }), false, false)).toBe(true);
    expect(passShowsStatusCheck(billing(), true, false)).toBe(true);
    expect(passShowsStatusCheck(billing(), true, true)).toBe(false);
  });

  it("words > given Thai > every line the page draws is already translated", () => {
    for (const english of [
      "Membership offer",
      "Choose your billing",
      "Best value",
      "Start free for 3 months — then ฿490/year",
      "Withdrawal fee discounts",
      "Reward boosts",
      "One pass, every platform",
      "Billing & membership FAQ",
      "Account",
      "GoGoPass is active",
      "Pilot enrollment is currently full.",
    ]) {
      expect(translateCopy(english, "th"), english).not.toBe(english);
    }
  });
});
