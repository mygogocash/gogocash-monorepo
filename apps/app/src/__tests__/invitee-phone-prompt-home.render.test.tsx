import { createElement } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #2586 decision D18 (founder, 25 Oct 2026): under the approved referral
 * rules the inviter's join points wait for the friend's verified phone, so
 * Home asks an invited friend with no verified phone to verify it. On main
 * nothing asks; the three "asks them" cases are RED there.
 *
 * Faked seams: the member's own GET /user/profile, and the rows of
 * GET /point/quest-progress, built by the real mapper from a server-shaped
 * payload. Everything else on Home is real, in fixtures mode.
 */
const live = vi.hoisted(() => ({
  profile: null as Record<string, unknown> | null,
  rows: [] as unknown[],
}));

// Same seam as customer-home.render.test.tsx; expo-router stays real there too.
vi.mock("@mobile/observability/client", () => ({
  resetObservabilityIdentity: vi.fn(),
}));
vi.mock("@mobile/account/customerAccountResource", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("@mobile/account/customerAccountResource")
    >();
  return {
    ...actual,
    useCustomerAccountResource: (
      options: Parameters<typeof actual.useCustomerAccountResource>[0],
    ) => {
      // The real hook always runs, so the hook order never changes.
      const real = actual.useCustomerAccountResource(options);
      if (options.resourceId !== "profile" || !live.profile) return real;
      return {
        ...real,
        data: live.profile,
        error: null,
        status: "ready" as const,
      };
    },
  };
});
vi.mock("@mobile/quest/questTaskResource", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useQuestTaskRows: () => ({
    error: null,
    retry: () => undefined,
    rows: live.rows,
    status: "ready",
  }),
}));
vi.mock("@mobile/i18n/useCatalogCountry", () => ({
  useCatalogCountry: () => "TH",
}));

import { ToastProvider } from "@mobile/components/Toast";
import { mapBackendQuestTasks } from "@mobile/quest/questTaskMapper";
import { CustomerHomeScreen } from "@mobile/screens/CustomerHomeScreen";
import { HomeGuideSheet } from "@mobile/screens/guide/home/HomeGuide";

const INVITED_WITHOUT_PHONE = {
  _id: "64b7f0c2a1b2c3d4e5f60718",
  provider: "line",
  referred_by: "507f1f77bcf86cd799439011",
  createdAt: "2026-10-05T03:00:00.000Z",
};

/** GET /point/quest-progress while REFERRAL_V2_ENABLED=true. */
const QUEST_PROGRESS_V2 = [
  {
    quest_id: "quest-1",
    reward_model: "task_v2",
    config_revision: 1,
    window: {
      start_at: "2026-10-01T00:00:00.000Z",
      end_at: "2026-10-31T16:59:59.999Z",
      timezone: "Asia/Bangkok",
    },
    tasks: [
      {
        task_key: "task-referral",
        task_type: "friend_referral",
        points: 200,
        wording_en: "Invite a friend",
        wording_th: "ชวนเพื่อน",
        completion_rule: "first_earning_conversion",
        referral_rules: "v2",
        max_referrals_per_user: 10,
        progress: {
          state: "not_started",
          current: 0,
          target: null,
          unit: "referral",
          cap_reached: false,
          cap_reason: null,
        },
      },
    ],
  },
];

const DEFAULT_WINDOW_WIDTH = window.innerWidth;

function setViewportWidth(width: number) {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    value: width,
    writable: true,
  });
}

beforeEach(() => {
  globalThis.localStorage.clear();
  live.profile = { ...INVITED_WITHOUT_PHONE };
  live.rows = mapBackendQuestTasks(QUEST_PROGRESS_V2, [], "en");
});

afterEach(() => {
  setViewportWidth(DEFAULT_WINDOW_WIDTH);
});

describe("Home > the invited friend's phone prompt (#2586 D18)", () => {
  it("design guide Home > given an invited member with no verified phone while referral v2 runs > then Home asks them to verify their phone", async () => {
    render(createElement(HomeGuideSheet, { brandCatalogData: null }));
    expect(await screen.findByTestId("invitee-phone-prompt")).toBeTruthy();
    expect(screen.getByText("Help your friend earn their reward")).toBeTruthy();
  });

  it("classic phone Home > given the same member > then Home asks them to verify their phone", async () => {
    setViewportWidth(390);
    render(createElement(ToastProvider, {}, createElement(CustomerHomeScreen)));
    expect(
      await screen.findByTestId("invitee-phone-prompt", {}, { timeout: 5000 }),
    ).toBeTruthy();
  });

  it("desktop Home > given the same member > then Home asks them to verify their phone", async () => {
    setViewportWidth(1280);
    render(createElement(ToastProvider, {}, createElement(CustomerHomeScreen)));
    expect(
      await screen.findByTestId("invitee-phone-prompt", {}, { timeout: 5000 }),
    ).toBeTruthy();
  });

  it("design guide Home > given a member nobody invited > then nothing asks", async () => {
    live.profile = { ...INVITED_WITHOUT_PHONE, referred_by: undefined };
    render(createElement(HomeGuideSheet, { brandCatalogData: null }));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
  });
});
