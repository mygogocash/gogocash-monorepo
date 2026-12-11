import { createElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/*
 * Rewarded ads pay bonus points (bonus coins until 11 Dec 2026), which never
 * count toward the quest's points (founder, 11 Nov 2026, option A; AdMob does
 * not allow ad rewards that turn into cash). How to earn lists three ways to
 * earn points. It says what one ad really pays, and how many a day, only when
 * an ad can run for this member, and only with the server's numbers.
 */

const ads = vi.hoisted(() => ({
  client: {
    supportsRewardedAd: true,
    configure: vi.fn(async () => undefined),
    load: vi.fn(async () => undefined),
    show: vi.fn(),
  },
}));
const api = vi.hoisted(() => ({
  status: {} as Record<string, unknown>,
  statusError: null as unknown,
  get: vi.fn(),
}));
const auth = vi.hoisted(() => ({
  session: { _id: "member-1", access_token: "test-token" } as Record<string, unknown> | null,
}));

vi.mock("@mobile/ads/rewardedAdClient", () => ({
  createRewardedAdPlatformClient: () => ads.client,
  rewardedAdPlatformClient: ads.client,
}));
vi.mock("@mobile/api/sharedClient", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/api/sharedClient")>()),
  getSharedMobileApiClient: vi.fn(async () => ({ get: api.get, post: vi.fn() })),
}));
const telemetry = vi.hoisted(() => ({ cardShown: vi.fn(), tapped: vi.fn() }));
vi.mock("@mobile/ads/rewardedAdTelemetry", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/ads/rewardedAdTelemetry")>()),
  trackRewardedAdCardShown: telemetry.cardShown,
  trackRewardedAdTapped: telemetry.tapped,
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@mobile/auth/useMobileSessionSnapshot")>()),
  useMobileSessionSnapshot: () => auth.session,
}));

import { ApiError } from "@mobile/api/client";
import { translateCopy } from "@mobile/i18n/messages";
import { QuestHowSheet } from "@mobile/screens/guide/quest/QuestGuideHow";

const STATUS_PATH = "/ads/rewarded/status";
const AD_LINE = "+10 bonus points each time. They don't count toward your rank.";

function renderHowSheet() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(createElement(QueryClientProvider, { client: queryClient }, createElement(QuestHowSheet, { prizes: [] })));
  return { ...view, queryClient };
}

/** Let the sheet draw and any status read finish. */
async function settle() {
  expect(await screen.findByText("3 ways to earn points")).toBeTruthy();
  await act(async () => {});
}

beforeEach(() => {
  delete process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS;
  ads.client.supportsRewardedAd = true;
  api.status = { remainingToday: 3, dailyCap: 5, lastGrantAt: null, pointsPerAd: 10, earnedPoints: 30 };
  api.statusError = null;
  api.get.mockReset();
  api.get.mockImplementation(async (path: string) => {
    if (path !== STATUS_PATH) throw new Error(`unexpected GET ${path}`);
    if (api.statusError) throw api.statusError;
    return api.status;
  });
  auth.session = { _id: "member-1", access_token: "test-token" };
  telemetry.cardShown.mockClear();
  telemetry.tapped.mockClear();
});

describe("How to earn > rewarded ads (option A, 11 Nov 2026)", () => {
  it("given any member > then three ways earn points, and the worked example adds up without ads", async () => {
    auth.session = null;
    renderHowSheet();
    await settle();
    for (const way of ["Shop through GoGoCash", "Shop a listed brand for the first time", "Invite friends"]) {
      expect(screen.getByText(way)).toBeTruthy();
    }
    expect(screen.queryByText("4 ways to earn points")).toBeNull();
    expect(screen.queryByText(/^Watch ads \d+ times$/)).toBeNull();
    expect(screen.getByText("550 points")).toBeTruthy();
  });

  it("given an ad can run > then Bonus points says what one ad pays and the daily limit, as the server sends them", async () => {
    api.status = { ...api.status, pointsPerAd: 7, dailyCap: 4 };
    renderHowSheet();
    expect(await screen.findByText("+7 bonus points each time. They don't count toward your rank.")).toBeTruthy();
    expect(screen.getByText("Bonus points")).toBeTruthy();
    expect(screen.getByText("Watch ads")).toBeTruthy();
    expect(screen.getByText("Up to 4 a day")).toBeTruthy();
    // Still three ways to earn points: the ad note is its own section.
    expect(screen.getByText("3 ways to earn points")).toBeTruthy();
  });

  it("given one point per ad > then the line says it in the singular", async () => {
    api.status = { ...api.status, pointsPerAd: 1 };
    renderHowSheet();
    expect(await screen.findByText("+1 bonus point each time. It doesn't count toward your rank.")).toBeTruthy();
  });

  it("given the note is showing > then opening How to earn sends no Watch ads card event", async () => {
    renderHowSheet();
    expect(await screen.findByText(AD_LINE)).toBeTruthy();
    expect(telemetry.cardShown).not.toHaveBeenCalled();
    expect(telemetry.tapped).not.toHaveBeenCalled();
  });

  it("given ads are switched off after the sheet read them > then the note goes away on the next read", async () => {
    const { queryClient } = renderHowSheet();
    expect(await screen.findByText(AD_LINE)).toBeTruthy();
    api.statusError = new ApiError("Not found", 404);
    await act(async () => {
      await queryClient.invalidateQueries();
    });
    await waitFor(() => expect(screen.queryByText(AD_LINE)).toBeNull());
  });

  it("given a signed-out guest > then no ad note and no status call", async () => {
    auth.session = null;
    renderHowSheet();
    await settle();
    expect(screen.queryByText("Bonus points")).toBeNull();
    expect(screen.queryByText("Watch ads")).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });

  it("given a platform with no rewarded ads (web) > then no ad note and no status call", async () => {
    ads.client.supportsRewardedAd = false;
    renderHowSheet();
    await settle();
    expect(screen.queryByText(AD_LINE)).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });

  it("given the build pins rewarded ads off > then no ad note and no status call", async () => {
    process.env.EXPO_PUBLIC_ENABLE_REWARDED_ADS = "0";
    renderHowSheet();
    await settle();
    expect(screen.queryByText(AD_LINE)).toBeNull();
    expect(api.get).not.toHaveBeenCalled();
  });

  it("given the server answers 404 (ads off) > then no ad note", async () => {
    api.statusError = new ApiError("Not found", 404);
    renderHowSheet();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(STATUS_PATH, expect.anything()));
    await settle();
    expect(screen.queryByText("Bonus points")).toBeNull();
  });

  it("given an older server that does not send the amount > then no ad note rather than a number of its own", async () => {
    delete api.status.pointsPerAd;
    renderHowSheet();
    await waitFor(() => expect(api.get).toHaveBeenCalledWith(STATUS_PATH, expect.anything()));
    await settle();
    expect(screen.queryByText("Bonus points")).toBeNull();
    expect(screen.queryByText(/bonus points each time/)).toBeNull();
  });

  it("copy > the new words resolve in Thai and Vietnamese", () => {
    expect(translateCopy("3 ways to earn points", "th")).toBe("ได้คะแนนจาก 3 ทาง");
    expect(translateCopy("3 ways to earn points", "vi")).toBe("3 cách nhận điểm");
    expect(translateCopy("Bonus points", "th")).toBe("คะแนนโบนัส");
    expect(translateCopy("Bonus points", "vi")).toBe("Điểm thưởng");
    expect(translateCopy("+{points} bonus points each time. They don't count toward your rank.", "th")).toBe(
      "+{points} คะแนนโบนัสต่อครั้ง ไม่นับรวมในอันดับ",
    );
    expect(translateCopy("+{points} bonus points each time. They don't count toward your rank.", "vi")).toBe(
      "+{points} điểm thưởng mỗi lần. Không tính vào thứ hạng.",
    );
    expect(translateCopy("Up to {count} a day", "th")).toBe("สูงสุด {count} ครั้งต่อวัน");
    expect(translateCopy("Up to {count} a day", "vi")).toBe("Tối đa {count} lần một ngày");
    expect(translateCopy("+1 bonus point each time. It doesn't count toward your rank.", "th")).toBe(
      "+1 คะแนนโบนัสต่อครั้ง ไม่นับรวมในอันดับ",
    );
    expect(translateCopy("+1 bonus point each time. It doesn't count toward your rank.", "vi")).toBe(
      "+1 điểm thưởng mỗi lần. Không tính vào thứ hạng.",
    );
  });
});
