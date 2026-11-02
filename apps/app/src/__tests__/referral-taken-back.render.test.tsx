import { createElement } from "react";
import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// Same seam the sibling referral render suites mock (expo-localization needs the
// native `expo` global that does not exist under happy-dom).
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US", languageCode: "en" }],
}));

/*
 * 18B (#4812, R119): a friend whose paid referral bonus was taken back keeps
 * what was earned (totals stay gross), and today's row says "Taken back" under
 * it. The render suite pins the fixture data source, so this seam serves ONLY
 * the `referral` resource, from a live-shaped list; `profile` keeps the real
 * hook (the pattern of referral-resource-error.render.test.tsx).
 */
const resourceControl = vi.hoisted(() => ({
  list: null as unknown[] | null,
}));

vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useCustomerAccountResource: (args: unknown) => {
      const resourceId = (args as { resourceId?: string } | undefined)
        ?.resourceId;
      if (resourceId === "referral" && resourceControl.list !== null) {
        return {
          data: resourceControl.list,
          endpoint: "/point/referral-list",
          error: null,
          retry: async () => undefined,
          source: "backend",
          status: "ready",
        };
      }
      return (actual.useCustomerAccountResource as (input: unknown) => unknown)(
        args,
      );
    },
  };
});

import { ToastProvider } from "@mobile/components/Toast";
import { CustomerReferralScreen } from "@mobile/screens/CustomerReferralScreen";

// `render` is wrapped by vitest.render.setup.ts with Theme/Locale/Favorites/Query
// providers; the screen additionally consumes useToast() for copy confirmation.
function renderScreen() {
  return render(
    createElement(ToastProvider, {}, createElement(CustomerReferralScreen)),
  );
}

/** One friend as GET /point/referral-list sends it (a bare array of these). */
function friendRecord(id: string, overrides: Record<string, unknown> = {}) {
  return {
    _id: `point-${id}`,
    bonus_conversion_count: 1,
    bonus_currency: "THB",
    bonus_earned: 50,
    createdAt: "2026-10-20T03:00:00.000Z",
    has_shopped: true,
    point: 0,
    referral_id: { _id: `user-${id}`, username: `friend_${id}` },
    type: "joined",
    ...overrides,
  };
}

afterEach(() => {
  resourceControl.list = null;
});

describe("referral screen > a friend whose bonus was taken back (18B, #4812)", () => {
  it("taken back > given one friend's bonus taken back > only that row says Taken back", () => {
    resourceControl.list = [
      friendRecord("a", { bonus_taken_back_count: 1 }),
      friendRecord("b", { bonus_earned: 20 }),
    ];
    renderScreen();

    expect(screen.getAllByTestId("referral-invite-taken-back")).toHaveLength(1);
    expect(screen.getAllByText("Taken back")).toHaveLength(1);
  });

  it("taken back > given no bonus taken back > no row says Taken back", () => {
    resourceControl.list = [
      friendRecord("a"),
      friendRecord("b", { bonus_earned: 20 }),
    ];
    renderScreen();

    expect(screen.queryByTestId("referral-invite-taken-back")).toBeNull();
    expect(screen.queryByText("Taken back")).toBeNull();
  });
});
