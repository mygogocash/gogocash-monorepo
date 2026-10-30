import { createElement } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #2586 D18: the invited friend's phone prompt on its own. Seams: the
 * member's profile, the quest rows (real mapper, server-shaped payload), the
 * market and the platform. The device memory is the real one, over the
 * render harness's in-memory localStorage.
 */
const live = vi.hoisted(() => ({
  market: "TH",
  platform: "web",
  profile: null as Record<string, unknown> | null,
  profileLoading: false,
  profileReads: [] as Array<{ enabled?: boolean }>,
  push: vi.fn(),
  questRowsReads: 0,
  rows: [] as unknown[],
}));

vi.mock("react-native", async () => {
  const actual =
    await vi.importActual<typeof import("react-native")>("react-native");
  return {
    ...actual,
    get Platform() {
      return { ...actual.Platform, OS: live.platform };
    },
  };
});
vi.mock("expo-router", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("expo-router");
  return {
    ...actual,
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => true,
      navigate: vi.fn(),
      push: live.push,
      replace: vi.fn(),
      setParams: vi.fn(),
    }),
  };
});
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
      if (options.resourceId === "profile") {
        live.profileReads.push({ enabled: options.enabled });
      }
      const real = actual.useCustomerAccountResource(options);
      if (options.resourceId !== "profile" || !live.profile) return real;
      if (live.profileLoading) {
        return { ...real, data: null, status: "loading" as const };
      }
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
  useQuestTaskRows: () => {
    live.questRowsReads += 1;
    return {
      error: null,
      retry: () => undefined,
      rows: live.rows,
      status: "ready",
    };
  },
}));
vi.mock("@mobile/i18n/useCatalogCountry", () => ({
  useCatalogCountry: () => live.market,
}));

import { mapBackendQuestTasks } from "@mobile/quest/questTaskMapper";
import { InviteePhonePrompt } from "@mobile/referral/InviteePhonePrompt";
import { setInviteePhonePromptStoreForTests } from "@mobile/referral/inviteePhonePromptMemory";

const ACCOUNT = "64b7f0c2a1b2c3d4e5f60718";
const KEY = `gogocash.inviteePhonePrompt.v1:${ACCOUNT}`;
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
const INVITED_WITHOUT_PHONE = {
  _id: ACCOUNT,
  provider: "line",
  referred_by: "507f1f77bcf86cd799439011",
  createdAt: "2026-10-05T03:00:00.000Z",
};

function questProgress(task: Record<string, unknown> = {}): unknown {
  return [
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
          progress: {
            state: "not_started",
            current: 0,
            target: null,
            unit: "referral",
            cap_reached: false,
            cap_reason: null,
          },
          ...task,
        },
      ],
    },
  ];
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  globalThis.localStorage.clear();
  setInviteePhonePromptStoreForTests(null);
  live.market = "TH";
  live.platform = "web";
  live.profileLoading = false;
  live.profile = { ...INVITED_WITHOUT_PHONE };
  live.rows = mapBackendQuestTasks(questProgress(), [], "en");
  live.push.mockClear();
  live.profileReads = [];
  live.questRowsReads = 0;
});

describe("InviteePhonePrompt (#2586 D18)", () => {
  it("given an invited member with no verified phone while referral v2 runs > then the card asks, with both buttons", async () => {
    render(createElement(InviteePhonePrompt));
    expect(await screen.findByTestId("invitee-phone-prompt")).toBeTruthy();
    expect(screen.getByText("Help your friend earn their reward")).toBeTruthy();
    expect(
      screen.getByText(
        "The friend who invited you can earn quest points when you verify your phone number.",
      ),
    ).toBeTruthy();
    expect(screen.getByTestId("invitee-phone-prompt-verify").textContent).toBe(
      "Verify phone",
    );
    expect(screen.getByTestId("invitee-phone-prompt-not-now").textContent).toBe(
      "Not now",
    );
  });

  it("given a verified phone > then no card", async () => {
    live.profile = {
      ...INVITED_WITHOUT_PHONE,
      verified_phone_e164: "+66812345678",
    };
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
  });

  it("given a member nobody invited > then no card", async () => {
    live.profile = { ...INVITED_WITHOUT_PHONE, referred_by: undefined };
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
  });

  it("given the referral task on the old rules (no referral_rules) > then no card", async () => {
    live.rows = mapBackendQuestTasks(
      questProgress({ referral_rules: undefined }),
      [],
      "en",
    );
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
  });

  it("given a member who joined before the quest started > then no card", async () => {
    live.profile = {
      ...INVITED_WITHOUT_PHONE,
      createdAt: "2026-09-20T03:00:00.000Z",
    };
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
  });

  it("given a member outside Thailand > then no card (the add-phone screen takes Thai numbers only)", async () => {
    live.market = "VN";
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
  });

  it("given a platform the add-phone flow does not run on > then no card", async () => {
    live.platform = "windows";
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
  });

  it("given a member outside Thailand > then the profile is not read and no quest rows are read", async () => {
    live.market = "VN";
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
    expect(live.profileReads.length).toBeGreaterThan(0);
    expect(live.profileReads.every((read) => read.enabled === false)).toBe(
      true,
    );
    expect(live.questRowsReads).toBe(0);
  });

  it("given a platform the add-phone flow does not run on > then the profile is not read and no quest rows are read", async () => {
    live.platform = "windows";
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
    expect(live.profileReads.every((read) => read.enabled === false)).toBe(
      true,
    );
    expect(live.questRowsReads).toBe(0);
  });

  it("on web, given a live snooze stored on this device > then no card on the very first render", () => {
    globalThis.localStorage.setItem(
      KEY,
      JSON.stringify({ until: Date.now() + 3 * 24 * 60 * 60 * 1000 }),
    );
    render(createElement(InviteePhonePrompt));
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
  });

  it("on web, given a snooze stored 365 days ahead > then the card shows on the very first render (it reads as no snooze)", () => {
    globalThis.localStorage.setItem(
      KEY,
      JSON.stringify({ until: Date.now() + 365 * 24 * 60 * 60 * 1000 }),
    );
    render(createElement(InviteePhonePrompt));
    expect(screen.getByTestId("invitee-phone-prompt")).toBeTruthy();
  });

  it("given the profile still loading > then no card", async () => {
    live.profileLoading = true;
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
  });

  it("Verify phone > opens the add-phone flow and hides the card for 7 days", async () => {
    render(createElement(InviteePhonePrompt));
    const verify = await screen.findByTestId("invitee-phone-prompt-verify");
    await act(async () => {});
    fireEvent.click(verify);
    expect(live.push).toHaveBeenCalledWith("/profile/verify-phone");
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
    await waitFor(() => {
      expect(globalThis.localStorage.getItem(KEY)).not.toBeNull();
    });
    const { until } = JSON.parse(
      globalThis.localStorage.getItem(KEY) ?? "{}",
    ) as { until: number };
    expect(until - Date.now()).toBeGreaterThan(SEVEN_DAYS_MS - 60_000);
    expect(until - Date.now()).toBeLessThanOrEqual(SEVEN_DAYS_MS);
  });

  it("Not now > hides the card, and after a cold start within 7 days it stays hidden", async () => {
    const first = render(createElement(InviteePhonePrompt));
    const notNow = await screen.findByTestId("invitee-phone-prompt-not-now");
    await act(async () => {});
    fireEvent.click(notNow);
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
    await waitFor(() => {
      expect(globalThis.localStorage.getItem(KEY)).not.toBeNull();
    });
    first.unmount();
    // A cold start: this session's copy is gone, the device keeps its memory.
    setInviteePhonePromptStoreForTests(null);
    render(createElement(InviteePhonePrompt));
    await settle();
    expect(screen.queryByTestId("invitee-phone-prompt")).toBeNull();
    expect(live.push).not.toHaveBeenCalled();
  });

  it("given a dismissal whose 7 days have passed > then the card asks again", async () => {
    globalThis.localStorage.setItem(
      KEY,
      JSON.stringify({ until: Date.now() - 1000 }),
    );
    render(createElement(InviteePhonePrompt));
    expect(await screen.findByTestId("invitee-phone-prompt")).toBeTruthy();
  });

  it("given another account dismissed it on this device > then this account still sees it", async () => {
    globalThis.localStorage.setItem(
      "gogocash.inviteePhonePrompt.v1:5f0000000000000000000001",
      JSON.stringify({ until: Date.now() + SEVEN_DAYS_MS }),
    );
    render(createElement(InviteePhonePrompt));
    expect(await screen.findByTestId("invitee-phone-prompt")).toBeTruthy();
  });
});
