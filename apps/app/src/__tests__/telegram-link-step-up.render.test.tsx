import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/*
 * #4666 and #4417 s3d: the Profile Telegram link. Telegram's pop-up takes the
 * bot's numeric id, as sign-in passes it. While a server switch is on, the
 * link asks "confirm it's you" for telegram_link, then sends Telegram's
 * confirmation again with the proof while it is at most 40 seconds old (a
 * refused link keeps it usable for 60, #4610), or asks the member to sign in
 * to Telegram once more, from a tap of their own, when it is older.
 */

const harness = vi.hoisted(() => ({
  link: vi.fn(),
  session: { _id: "member-1", access_token: "backend-token" },
  widget: vi.fn(),
}));

vi.mock("expo-router", () => ({ useFocusEffect: () => {} }));
vi.mock("@mobile/config/env", () => ({
  getMobileEnv: () => ({
    accountDataSource: "backend",
    apiUrl: "https://api.test",
  }),
}));
vi.mock("@mobile/auth/useMobileSessionSnapshot", () => ({
  useMobileSessionSnapshot: () => harness.session,
}));
vi.mock("@mobile/auth/sharedSessionStore", () => ({
  getSharedSessionStore: async () => ({
    clearSession: vi.fn(),
    getSession: async () => harness.session,
    setSession: vi.fn(),
  }),
}));
vi.mock("@mobile/auth/telegramLogin", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@mobile/auth/telegramLogin")>();
  return { ...original, requestTelegramLogin: harness.widget };
});
vi.mock("@mobile/auth/socialLinkClient", async (importOriginal) => {
  const original =
    await importOriginal<typeof import("@mobile/auth/socialLinkClient")>();
  return {
    ...original,
    fetchSocialLinkState: vi.fn(),
    linkTelegramAccount: harness.link,
  };
});

import { useSocialLinks } from "@mobile/account/useSocialLinks";
import { SocialLinkError } from "@mobile/auth/socialLinkClient";
import type { TelegramAuthPayload } from "@mobile/auth/telegramLogin";

const LINKED = {
  canUnlink: { facebook: false, google: false, line: false, telegram: true },
  links: { facebook: false, google: false, line: false, telegram: true },
};

/** A Telegram confirmation signed `ageSeconds` ago. The app never checks its hash. */
function confirmation(hash: string, ageSeconds = 0): TelegramAuthPayload {
  return {
    auth_date: Math.floor(Date.now() / 1000) - ageSeconds,
    first_name: "Somchai",
    hash,
    id: 4242,
  };
}

/** What the hook hands the link client for one request. */
function sent(payload: TelegramAuthPayload, reauthProof?: string) {
  return {
    apiUrl: "https://api.test",
    backendAccessToken: "backend-token",
    payload,
    ...(reauthProof ? { reauthProof } : {}),
  };
}

const asked = () => new SocialLinkError("STEP_UP_REQUIRED", 400);
const popupError = (code: string) =>
  Object.assign(new Error("Telegram pop-up"), { code });

async function linkTelegram(options?: Parameters<typeof useSocialLinks>[0]) {
  const { result } = renderHook(() => useSocialLinks(options));
  let outcome: unknown;
  await act(async () => {
    outcome = await result.current.link("telegram");
  });
  return { outcome, result };
}

function resetHarness() {
  harness.link.mockReset();
  harness.widget.mockReset();
  harness.session = { _id: "member-1", access_token: "backend-token" };
}

describe("Profile Telegram link: Telegram's pop-up gets the bot's numeric id (#4666)", () => {
  beforeEach(() => {
    resetHarness();
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_ID", "");
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_USERNAME", "GoGoCashAppBot");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("the production bot's username > the pop-up opens with its numeric id, as sign-in's does", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1"));
    harness.link.mockResolvedValueOnce(LINKED);
    const { outcome } = await linkTelegram();
    expect(harness.widget.mock.calls).toEqual([["8471948428"]]);
    expect(outcome).toEqual({ status: "linked" });
  });

  it("a bot username with no known id > the provider is unavailable, and Telegram never opens", async () => {
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_USERNAME", "SomeOtherBot");
    const { outcome } = await linkTelegram();
    expect(harness.widget).not.toHaveBeenCalled();
    expect(harness.link).not.toHaveBeenCalled();
    expect(outcome).toEqual({ code: "PROVIDER_UNAVAILABLE", status: "failed" });
  });

  it("PIN: no bot id and no username > the provider is unavailable, and Telegram never opens", async () => {
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_USERNAME", "");
    const { outcome } = await linkTelegram();
    expect(harness.widget).not.toHaveBeenCalled();
    expect(outcome).toEqual({ code: "PROVIDER_UNAVAILABLE", status: "failed" });
  });
});

describe("Profile Telegram link and step 1 (#4417 s3d)", () => {
  beforeEach(() => {
    resetHarness();
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_ID", "8471948428");
    // The base reads the username; with it set, the PINs below pass on the base too.
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_USERNAME", "GoGoCashAppBot");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("PIN: the server links at once (switches off) > one pop-up, no step 1, the confirmation unchanged and no proof", async () => {
    const first = confirmation("hash-1");
    harness.widget.mockResolvedValueOnce(first);
    harness.link.mockResolvedValueOnce(LINKED);
    const requestProof = vi.fn(async () => "never");
    const requestTelegramAgain = vi.fn(async () => null);
    const { outcome } = await linkTelegram({
      requestProof,
      requestTelegramAgain,
    });
    expect(outcome).toEqual({ status: "linked" });
    expect(harness.widget).toHaveBeenCalledTimes(1);
    expect(requestProof).not.toHaveBeenCalled();
    expect(requestTelegramAgain).not.toHaveBeenCalled();
    expect(harness.link.mock.calls).toEqual([[sent(first)]]);
  });

  it("the server asks > step 1 for telegram_link, then the same confirmation again with the proof", async () => {
    const first = confirmation("hash-1");
    harness.widget.mockResolvedValueOnce(first);
    harness.link.mockRejectedValueOnce(asked()).mockResolvedValueOnce(LINKED);
    const requestProof = vi.fn(async () => "proof-1");
    const requestTelegramAgain = vi.fn(async () => null);
    const { outcome, result } = await linkTelegram({
      requestProof,
      requestTelegramAgain,
    });
    expect(requestProof.mock.calls).toEqual([
      [{ again: false, purpose: "telegram_link", support: false }],
    ]);
    expect(requestTelegramAgain).not.toHaveBeenCalled();
    expect(harness.widget).toHaveBeenCalledTimes(1);
    expect(harness.link.mock.calls).toEqual([
      [sent(first)],
      [sent(first, "proof-1")],
    ]);
    expect(outcome).toEqual({ status: "linked" });
    expect(result.current.state.links.telegram).toBe(true);
  });

  it("a confirmation older than 40 seconds by then > Telegram opens again from the member's tap, and that one goes with the proof", async () => {
    const first = confirmation("hash-1", 120);
    const second = confirmation("hash-2");
    harness.widget.mockResolvedValueOnce(first);
    harness.link.mockRejectedValueOnce(asked()).mockResolvedValueOnce(LINKED);
    const requestTelegramAgain = vi.fn(async () => second);
    const { outcome } = await linkTelegram({
      requestProof: vi.fn(async () => "proof-1"),
      requestTelegramAgain,
    });
    expect(requestTelegramAgain).toHaveBeenCalledTimes(1);
    expect(harness.widget).toHaveBeenCalledTimes(1);
    expect(harness.link.mock.calls).toEqual([
      [sent(first)],
      [sent(second, "proof-1")],
    ]);
    expect(outcome).toEqual({ status: "linked" });
  });

  it("the member closes the Telegram step > cancelled, and nothing more is sent", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1", 120));
    harness.link.mockRejectedValueOnce(asked());
    const { outcome } = await linkTelegram({
      requestProof: vi.fn(async () => "proof-1"),
      requestTelegramAgain: vi.fn(async () => null),
    });
    expect(outcome).toEqual({ status: "cancelled" });
    expect(harness.link).toHaveBeenCalledTimes(1);
  });

  it("the member closes Telegram's second window > cancelled, and nothing more is sent", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1", 120));
    harness.link.mockRejectedValueOnce(asked());
    const { outcome } = await linkTelegram({
      requestProof: vi.fn(async () => "proof-1"),
      requestTelegramAgain: vi.fn(async () => {
        throw popupError("auth/popup-closed-by-user");
      }),
    });
    expect(outcome).toEqual({ status: "cancelled" });
    expect(harness.link).toHaveBeenCalledTimes(1);
  });

  it("the second pop-up is blocked > the in-app browser words, and nothing more is sent", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1", 120));
    harness.link.mockRejectedValueOnce(asked());
    const { outcome } = await linkTelegram({
      requestProof: vi.fn(async () => "proof-1"),
      requestTelegramAgain: vi.fn(async () => {
        throw popupError("auth/popup-blocked");
      }),
    });
    expect(outcome).toEqual({ code: "IN_APP_BROWSER", status: "failed" });
    expect(harness.link).toHaveBeenCalledTimes(1);
  });

  it("the member closes step 1 > cancelled, one request, and Telegram does not open again", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1", 120));
    harness.link.mockRejectedValueOnce(asked());
    const requestTelegramAgain = vi.fn(async () => confirmation("hash-2"));
    const { outcome } = await linkTelegram({
      requestProof: vi.fn(async () => null),
      requestTelegramAgain,
    });
    expect(outcome).toEqual({ status: "cancelled" });
    expect(harness.link).toHaveBeenCalledTimes(1);
    expect(requestTelegramAgain).not.toHaveBeenCalled();
  });

  it("the server says support > the sheet opens on support for telegram_link", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1"));
    harness.link.mockRejectedValueOnce(
      new SocialLinkError("SUPPORT_REQUIRED", 400),
    );
    const requestProof = vi.fn(async () => null);
    const { outcome } = await linkTelegram({
      requestProof,
      requestTelegramAgain: vi.fn(async () => null),
    });
    expect(requestProof.mock.calls).toEqual([
      [{ again: false, purpose: "telegram_link", support: true }],
    ]);
    expect(outcome).toEqual({ status: "cancelled" });
  });

  it("the proof is refused twice > two rounds, the second says again, then the words", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1"));
    harness.link.mockRejectedValue(asked());
    const requestProof = vi
      .fn()
      .mockResolvedValueOnce("proof-1")
      .mockResolvedValueOnce("proof-2");
    const { outcome } = await linkTelegram({
      requestProof,
      requestTelegramAgain: vi.fn(async () => null),
    });
    expect(requestProof).toHaveBeenCalledTimes(2);
    expect(requestProof).toHaveBeenLastCalledWith({
      again: true,
      purpose: "telegram_link",
      support: false,
    });
    expect(harness.link.mock.calls.map(([body]) => body.reauthProof)).toEqual([
      undefined,
      "proof-1",
      "proof-2",
    ]);
    expect(outcome).toEqual({ code: "STEP_UP_REQUIRED", status: "failed" });
  });

  it("the account changes during step 1 > the session words, and the proof is never sent", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1"));
    harness.link.mockRejectedValueOnce(asked());
    const requestProof = vi.fn(async () => {
      harness.session = { _id: "member-2", access_token: "backend-token-2" };
      return "proof-1";
    });
    const { outcome } = await linkTelegram({
      requestProof,
      requestTelegramAgain: vi.fn(async () => null),
    });
    expect(outcome).toEqual({
      code: "SESSION_REAUTH_REQUIRED",
      status: "failed",
    });
    expect(harness.link).toHaveBeenCalledTimes(1);
  });

  it("PIN: a page without the Telegram step > the words, one request, no step 1", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1"));
    harness.link.mockRejectedValueOnce(asked());
    const requestProof = vi.fn(async () => "proof-1");
    const { outcome } = await linkTelegram({ requestProof });
    expect(outcome).toEqual({ code: "STEP_UP_REQUIRED", status: "failed" });
    expect(requestProof).not.toHaveBeenCalled();
    expect(harness.link).toHaveBeenCalledTimes(1);
  });

  it("PIN: a refusal that is not step 1 > its own words, no step 1", async () => {
    harness.widget.mockResolvedValueOnce(confirmation("hash-1"));
    harness.link.mockRejectedValueOnce(
      new SocialLinkError("IDENTITY_TAKEN", 409),
    );
    const requestProof = vi.fn(async () => "proof-1");
    const { outcome } = await linkTelegram({
      requestProof,
      requestTelegramAgain: vi.fn(async () => null),
    });
    expect(outcome).toEqual({ code: "IDENTITY_TAKEN", status: "failed" });
    expect(requestProof).not.toHaveBeenCalled();
  });
});

describe("Profile Telegram link: how old a confirmation may be to go again (#4417 s3d)", () => {
  beforeEach(() => {
    resetHarness();
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_ID", "8471948428");
    vi.stubEnv("EXPO_PUBLIC_TELEGRAM_BOT_USERNAME", "GoGoCashAppBot");
    // A frozen clock: the confirmation's age is exact.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-30T03:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  it.each([
    ["40 seconds old > the same confirmation goes again", 40, false],
    ["41 seconds old > Telegram opens again", 41, true],
    ["signed 5 seconds ahead of this clock > Telegram opens again", -5, true],
  ] as const)("%s", async (_name, ageSeconds, opensAgain) => {
    const first = confirmation("hash-1", ageSeconds);
    const second = confirmation("hash-2");
    harness.widget.mockResolvedValueOnce(first);
    harness.link.mockRejectedValueOnce(asked()).mockResolvedValueOnce(LINKED);
    const requestTelegramAgain = vi.fn(async () => second);
    const { outcome } = await linkTelegram({
      requestProof: vi.fn(async () => "proof-1"),
      requestTelegramAgain,
    });
    expect(outcome).toEqual({ status: "linked" });
    expect(requestTelegramAgain).toHaveBeenCalledTimes(opensAgain ? 1 : 0);
    expect(harness.link.mock.calls).toEqual([
      [sent(first)],
      [sent(opensAgain ? second : first, "proof-1")],
    ]);
  });

  it("the clock moves 41 seconds while step 1 is open > Telegram opens again, and the fresh confirmation goes with the proof", async () => {
    const first = confirmation("hash-1");
    harness.widget.mockResolvedValueOnce(first);
    harness.link.mockRejectedValueOnce(asked()).mockResolvedValueOnce(LINKED);
    const requestProof = vi.fn(async () => {
      vi.setSystemTime(Date.now() + 41_000);
      return "proof-1";
    });
    const requestTelegramAgain = vi.fn(async () => confirmation("hash-2"));
    const { outcome } = await linkTelegram({
      requestProof,
      requestTelegramAgain,
    });
    expect(outcome).toEqual({ status: "linked" });
    expect(requestTelegramAgain).toHaveBeenCalledTimes(1);
    expect(harness.link.mock.calls).toEqual([
      [sent(first)],
      [sent(confirmation("hash-2"), "proof-1")],
    ]);
    // Signed at the moved clock, not at the first confirmation's clock.
    expect(harness.link.mock.calls[1]?.[0].payload.auth_date).toBe(
      Math.floor(Date.now() / 1000),
    );
  });
});
