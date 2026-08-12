import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  webProfileWalletSummary,
  webWalletCashbackSummary,
} from "@mobile/design/webDesignParity";

const accountDataSource = vi.hoisted(() => ({ current: "backend" as string }));

vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({ accountDataSource: accountDataSource.current }),
}));

import {
  resolveWalletHeroMoney,
  resolveWalletIdentity,
} from "@mobile/account/walletIdentity";

describe("resolveWalletIdentity (#1335)", () => {
  beforeEach(() => {
    accountDataSource.current = "backend";
  });

  it("uses the live profile username and masks the live user id", () => {
    expect(
      resolveWalletIdentity({
        profile: {
          _id: "684a31c4ddc06da72b981234",
          provider: "phone",
          username: "Fronk98",
        },
        session: {
          _id: "session-9999",
          membership_tier: "gogopass",
          username: "Older session name",
        },
      }),
    ).toMatchObject({
      maskedId: "***1234",
      tier: "gogopass",
      userId: "684a31c4ddc06da72b981234",
      username: "Fronk98",
    });
  });

  it("falls back to backend session identity without leaking fixture values", () => {
    expect(
      resolveWalletIdentity({
        profile: null,
        session: { _id: "member-5678", username: "Session User" },
      }),
    ).toMatchObject({
      maskedId: "***5678",
      userId: "member-5678",
      username: "Session User",
    });

    expect(
      resolveWalletIdentity({ profile: null, session: null }),
    ).toMatchObject({
      avatarUrl: null,
      maskedId: "",
      userId: "",
      username: "",
    });
  });

  it("prefers the session avatar and otherwise uses the live profile avatar", () => {
    const profile = {
      _id: "member-1234",
      avatar_url: "https://cdn.example/profile.png",
      provider: "phone",
    };

    expect(
      resolveWalletIdentity({
        profile,
        session: { avatar_url: "https://cdn.example/session.png" },
      }).avatarUrl,
    ).toBe("https://cdn.example/session.png");
    expect(resolveWalletIdentity({ profile, session: {} }).avatarUrl).toBe(
      "https://cdn.example/profile.png",
    );
  });

  it("keeps the established design fixture only in fixtures mode", () => {
    accountDataSource.current = "fixtures";

    expect(
      resolveWalletIdentity({ profile: null, session: null }),
    ).toMatchObject({
      maskedId: webProfileWalletSummary.maskedId,
      userId: webProfileWalletSummary.userId,
      username: webProfileWalletSummary.username,
    });
  });
});

describe("resolveWalletHeroMoney (#1335)", () => {
  it("uses the withdrawable GoGoCash metric, not the lifetime primary metric (#1419)", () => {
    expect(
      resolveWalletHeroMoney("backend", [
        {
          amount: "9,876.54",
          amountTHB: 9876.54,
          currency: "THB",
          hint: "Lifetime confirmed",
          label: "Total earned cashback",
          metricId: "totalEarned",
          primary: true,
        },
        {
          amount: "876.54",
          amountTHB: 876.54,
          currency: "THB",
          hint: "Available now",
          label: "Withdrawable — GoGoCash",
          metricId: "gogocashWithdrawable",
          primary: false,
        },
      ]),
    ).toEqual({ amount: "876.54", currency: "THB" });
  });

  it("fails closed rather than substituting another metric when withdrawable is missing", () => {
    expect(
      resolveWalletHeroMoney("backend", [
        {
          amount: "9,876.54",
          currency: "THB",
          hint: "Lifetime confirmed",
          label: "Total earned cashback",
          metricId: "totalEarned",
          primary: true,
        },
      ]),
    ).toEqual({ amount: "—", currency: "THB" });
  });

  it("fails closed in backend mode when money is unavailable", () => {
    expect(resolveWalletHeroMoney("backend", null)).toEqual({
      amount: "—",
      currency: "THB",
    });
  });

  it("uses the design fixture only in fixtures mode", () => {
    const withdrawableFixture = webWalletCashbackSummary.metrics.find(
      (metric) => metric.metricId === "gogocashWithdrawable",
    );

    expect(resolveWalletHeroMoney("fixtures", null)).toEqual({
      amount: withdrawableFixture?.amount,
      currency: withdrawableFixture?.currency,
    });
  });
});
