import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { exchangeFirebaseIdToken } from "@mobile/auth/firebaseLogin";
import {
  captureReferralFromUrl,
  captureReferralId,
  consumePendingReferralId,
  peekPendingReferralId,
  readInviteCodeFromText,
  type ReferralStore,
  resetPendingReferralForTests,
  setReferralLandAnalytics,
  setReferralStoreForTests,
} from "@mobile/auth/pendingReferral";

/** Synthetic Mongo ObjectIds — the shape `buildReferralInviteUrl` emits. */
const ANN = "507f1f77bcf86cd799439011";
const BOB = "507f191e810c19729de860ea";

const DAY_MS = 24 * 60 * 60 * 1000;
const CLICKED_AT = new Date("2026-08-11T00:00:00.000Z").getTime();

/**
 * Stands in for both real backends: `localStorage` returns synchronously,
 * `AsyncStorage` returns promises. Resolving async here is the stricter of the
 * two, so passing under it means the phone path holds.
 */
function fakeStore(): ReferralStore & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: async (key: string) => map.get(key) ?? null,
    removeItem: async (key: string) => void map.delete(key),
    setItem: async (key: string, value: string) => void map.set(key, value),
  };
}

/** Wait out the fire-and-forget persistence write inside captureReferralId. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Kill the app and reopen it: module memory dies, on-device storage does not.
 * The reset helper clears both, so the persisted bytes are carried across by
 * hand — otherwise the test would prove nothing about surviving a restart.
 */
async function simulateAppRestart(previous: ReturnType<typeof fakeStore>) {
  const onDisk = new Map(previous.map);
  await resetPendingReferralForTests();

  const revived = fakeStore();
  onDisk.forEach((value, key) => revived.map.set(key, value));
  setReferralStoreForTests(revived);
  return revived;
}

describe("pendingReferral", () => {
  let store: ReturnType<typeof fakeStore>;

  beforeEach(() => {
    store = fakeStore();
    setReferralStoreForTests(store);
  });

  afterEach(async () => {
    await resetPendingReferralForTests();
    vi.useRealTimers();
  });

  it("peekPendingReferralId > given nothing captured > then null", async () => {
    await expect(peekPendingReferralId()).resolves.toBeNull();
  });

  it("captureReferralId > given a valid ObjectId > then peek returns it without consuming", async () => {
    expect(captureReferralId(ANN)).toBe(true);
    await expect(peekPendingReferralId()).resolves.toBe(ANN);
    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });

  it("captureReferralId > given junk > then rejected and nothing stored", async () => {
    const rejected = [
      null,
      undefined,
      "",
      "   ",
      "not-an-objectid",
      ANN.slice(0, 23),
      `${ANN}ff`,
      "zzzf1f77bcf86cd799439011",
    ];
    for (const bad of rejected) {
      expect(captureReferralId(bad)).toBe(false);
    }
    await expect(peekPendingReferralId()).resolves.toBeNull();
  });

  it("captureReferralFromUrl > given the web invite link > then captures the code", async () => {
    expect(captureReferralFromUrl(`https://gogocash.com/?referral_id=${ANN}`)).toBe(
      true,
    );
    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });

  it("captureReferralFromUrl > given a native deep link with extra params > then captures the code", async () => {
    expect(
      captureReferralFromUrl(
        `gogocash://home?utm_source=line&referral_id=${ANN}#frag`,
      ),
    ).toBe(true);
    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });

  it("captureReferralFromUrl > given no referral param > then no capture", async () => {
    expect(captureReferralFromUrl("https://gogocash.com/?utm_source=line")).toBe(
      false,
    );
    expect(captureReferralFromUrl(null)).toBe(false);
    await expect(peekPendingReferralId()).resolves.toBeNull();
  });

  it("captureReferralId > given a second link > then the most recent one wins", async () => {
    // Founder decision 2026-08-11: last click is credited, not first.
    captureReferralId(ANN);
    captureReferralId(BOB);
    await expect(peekPendingReferralId()).resolves.toBe(BOB);
  });

  it("peekPendingReferralId > given a click 89 days ago > then still credited", async () => {
    // Owner decision 2026-09-14 (#2608): an opened link holds its claim for 90
    // days, the same as the server keeps the open record. It was 30 before.
    vi.useFakeTimers();
    vi.setSystemTime(CLICKED_AT);
    captureReferralId(ANN);

    vi.setSystemTime(CLICKED_AT + 89 * DAY_MS);
    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });

  it("peekPendingReferralId > given a click 91 days ago > then expired and cleared", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLICKED_AT);
    captureReferralId(ANN);

    vi.setSystemTime(CLICKED_AT + 91 * DAY_MS);
    await expect(peekPendingReferralId()).resolves.toBeNull();
    // Expiry must purge the store, not merely hide the value.
    await expect(consumePendingReferralId()).resolves.toBeNull();
  });

  it("consumePendingReferralId > given a captured code > then returns it once", async () => {
    captureReferralId(ANN);
    await expect(consumePendingReferralId()).resolves.toBe(ANN);
    await expect(peekPendingReferralId()).resolves.toBeNull();
    await expect(consumePendingReferralId()).resolves.toBeNull();
  });

  it("survives an app restart — the founder's 90-day promise on phones", async () => {
    // The whole point of AsyncStorage over in-memory: kill the app, come back
    // tomorrow, still get credited. Simulated by wiping module memory while
    // leaving the persistent store intact.
    captureReferralId(ANN);
    await flush();
    expect(store.map.get("gogocash.pendingReferral.v1")).toContain(ANN);

    store = await simulateAppRestart(store);

    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });

  it("survives an app restart when the link carried a short ?ref= code", async () => {
    // The pretty link is the one members actually share, so it must clear the
    // same 90-day bar as the raw-id link above. Until #2205 the stored entry was
    // validated on read-back against the 24-hex id shape ONLY, so a short code
    // was written to disk and then silently discarded on the next cold start —
    // tap today, sign up tomorrow, referrer paid nothing.
    expect(captureReferralFromUrl("https://app.gogocash.co/?ref=K7M2QX")).toBe(true);
    await flush();

    store = await simulateAppRestart(store);

    await expect(peekPendingReferralId()).resolves.toBe("K7M2QX");
  });

  it("captureReferralFromUrl > given LINE's liff.state wrapper > then reads the code inside", async () => {
    // Opening https://liff.line.me/<liffId>?ref=CODE hands our Endpoint URL the
    // original query percent-encoded inside `liff.state`, so the bare `[?&]ref=`
    // match never fires. Invite links are shared in LINE chats, so this is the
    // main route, not an edge case.
    expect(
      captureReferralFromUrl("https://app.gogocash.co/?liff.state=%3Fref%3DK7M2QX"),
    ).toBe(true);
    await expect(peekPendingReferralId()).resolves.toBe("K7M2QX");
  });

  it("captureReferralFromUrl > given liff.state carrying a path and referral_id > then reads it", async () => {
    expect(
      captureReferralFromUrl(
        `https://app.gogocash.co/?liff.state=%2Fhome%3Freferral_id%3D${ANN}`,
      ),
    ).toBe(true);
    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });

  it("emits a land event with the link shape and never the code (#2248)", () => {
    const land = vi.fn();
    setReferralLandAnalytics(land);

    expect(captureReferralFromUrl("https://app.gogocash.co/?ref=K7M2QX")).toBe(
      true,
    );
    expect(land).toHaveBeenCalledWith({ linkShape: "ref" });
    expect(JSON.stringify(land.mock.calls)).not.toContain("K7M2QX");

    land.mockClear();
    expect(
      captureReferralFromUrl(`https://gogocash.com/?referral_id=${ANN}`),
    ).toBe(true);
    expect(land).toHaveBeenCalledWith({ linkShape: "referral_id" });
    expect(JSON.stringify(land.mock.calls)).not.toContain(ANN);

    land.mockClear();
    expect(
      captureReferralFromUrl(
        "https://app.gogocash.co/?liff.state=%3Fref%3DK7M2QX",
      ),
    ).toBe(true);
    expect(land).toHaveBeenCalledWith({ linkShape: "liff_state" });
  });

  it("keeps a restart-restored entry that is still inside the window", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLICKED_AT);
    captureReferralId(ANN);
    await vi.advanceTimersByTimeAsync(0);

    store = await simulateAppRestart(store);
    vi.setSystemTime(CLICKED_AT + 89 * DAY_MS);

    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });

  it("drops a restart-restored entry that has since expired", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(CLICKED_AT);
    captureReferralId(ANN);
    await vi.advanceTimersByTimeAsync(0);

    store = await simulateAppRestart(store);
    vi.setSystemTime(CLICKED_AT + 91 * DAY_MS);

    await expect(peekPendingReferralId()).resolves.toBeNull();
  });

  it("ignores a corrupt stored entry instead of throwing in the auth path", async () => {
    store.map.set("gogocash.pendingReferral.v1", "{not json");
    await expect(peekPendingReferralId()).resolves.toBeNull();

    store.map.set(
      "gogocash.pendingReferral.v1",
      JSON.stringify({ capturedAt: "yesterday", id: ANN }),
    );
    await expect(peekPendingReferralId()).resolves.toBeNull();
  });

  /**
   * Short codes are the second accepted form. The API mints six-character
   * Crockford Base32 codes and `resolveEligibleReferral` takes either a raw
   * ObjectId or a code on the same `referral_id` field, so the app has to be
   * willing to carry both — a `?ref=` link that captured nothing would credit
   * nobody, which is exactly the bug this module was built to end.
   */
  it("captureReferralId > given a six-character short code > then accepted", async () => {
    expect(captureReferralId("K7M2QX")).toBe(true);
    await expect(peekPendingReferralId()).resolves.toBe("K7M2QX");
  });

  it("captureReferralId > given a lowercase code with look-alikes > then folded to canonical form", async () => {
    // Crockford's own decoding rule, matching the API's normalizeReferralCode:
    // O reads as 0, I and L read as 1. Someone typing a code off a screenshot
    // must land on the same code the API stored.
    expect(captureReferralId("k7m2qo")).toBe(true);
    await expect(peekPendingReferralId()).resolves.toBe("K7M2Q0");
  });

  it("captureReferralId > given a wrong-length or non-alphabet code > then rejected", async () => {
    for (const bad of ["K7M2Q", "K7M2QXX", "K7M2QU", "K7M2Q!"]) {
      expect(captureReferralId(bad)).toBe(false);
    }
    await expect(peekPendingReferralId()).resolves.toBeNull();
  });

  it("captureReferralFromUrl > given a ?ref= invite link > then captures the code", async () => {
    expect(captureReferralFromUrl("https://gogocash.com/?ref=K7M2QX")).toBe(true);
    await expect(peekPendingReferralId()).resolves.toBe("K7M2QX");
  });

  it("captureReferralFromUrl > given a native deep link carrying ?ref= > then captures the code", async () => {
    expect(
      captureReferralFromUrl("gogocash://home?utm_source=line&ref=K7M2QX#frag"),
    ).toBe(true);
    await expect(peekPendingReferralId()).resolves.toBe("K7M2QX");
  });

  it("captureReferralFromUrl > given both referral_id and ref > then referral_id wins", async () => {
    expect(
      captureReferralFromUrl(`https://gogocash.com/?referral_id=${ANN}&ref=K7M2QX`),
    ).toBe(true);
    await expect(peekPendingReferralId()).resolves.toBe(ANN);
  });
});

/**
 * The seam the original bug lived in. Every piece was individually correct —
 * the link builder built links, the backend credited points — but nothing
 * asserted the code actually travelled between them, so referrals silently
 * paid nobody. These are the tests that would have caught it.
 */
describe("readInviteCodeFromText", () => {
  it("reads the code from a pasted short link inside other text", () => {
    expect(
      readInviteCodeFromText("Join me! https://gogocash.co/?ref=K7M2QX&utm=line"),
    ).toBe("K7M2QX");
  });

  it("reads the code inside LINE's liff.state wrapper", () => {
    expect(
      readInviteCodeFromText(
        "https://liff.line.me/123-abc?liff.state=%2F%3Fref%3DK7M2QX",
      ),
    ).toBe("K7M2QX");
  });

  it("ignores referral_id links and plain typed text", () => {
    expect(readInviteCodeFromText(`https://gogocash.co/?referral_id=${ANN}`)).toBeNull();
    expect(readInviteCodeFromText("K7M2QX")).toBeNull();
  });
});

describe("referral code reaches the signup request", () => {
  function failingFetch() {
    return vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response(JSON.stringify({ message: "rejected" }), {
          headers: { "Content-Type": "application/json" },
          status: 500,
        }),
    );
  }

  function sentBody(fetchImpl: ReturnType<typeof failingFetch>) {
    const init = fetchImpl.mock.calls[0]?.[1];
    if (!init) throw new Error("Expected a captured request.");
    return JSON.parse(String(init.body)) as Record<string, unknown>;
  }

  beforeEach(async () => {
    await resetPendingReferralForTests();
  });

  it("sends referral_id on register", async () => {
    const fetchImpl = failingFetch();
    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api.example",
        fetchImpl,
        idToken: "firebase-token",
        intent: "register",
        referralId: ANN,
      }),
    ).rejects.toThrow();

    expect(fetchImpl.mock.calls[0]?.[0]).toBe("https://api.example/auth/register");
    expect(sentBody(fetchImpl)).toMatchObject({ referral_id: ANN });
  });

  it("omits referral_id on login — an existing user must not carry one", async () => {
    const fetchImpl = failingFetch();
    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api.example",
        fetchImpl,
        idToken: "firebase-token",
        intent: "login",
        referralId: ANN,
      }),
    ).rejects.toThrow();

    expect(sentBody(fetchImpl)).not.toHaveProperty("referral_id");
  });

  it("omits referral_id entirely when there is no referral", async () => {
    const fetchImpl = failingFetch();
    await expect(
      exchangeFirebaseIdToken({
        apiUrl: "https://api.example",
        fetchImpl,
        idToken: "firebase-token",
        intent: "register",
      }),
    ).rejects.toThrow();

    // Absent, not null or "" — the backend treats a present key as meaningful.
    expect(sentBody(fetchImpl)).not.toHaveProperty("referral_id");
  });
});
