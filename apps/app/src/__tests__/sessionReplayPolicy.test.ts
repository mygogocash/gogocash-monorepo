import { describe, expect, it } from "vitest";

import {
  isSessionInReplaySample,
  isSessionReplayBlockedPath,
  SESSION_REPLAY_BLOCKLIST_PREFIXES,
  SESSION_REPLAY_SAMPLE_RATE,
  shouldRecordSessionReplay,
} from "@mobile/analytics/sessionReplayPolicy";

describe("sessionReplayPolicy > blocklist", () => {
  it("exports the money/KYC prefixes from the D8 contract", () => {
    expect([...SESSION_REPLAY_BLOCKLIST_PREFIXES]).toEqual([
      "/withdraw",
      "/method",
      "/profile/info",
      "/link-mycashback",
    ]);
  });

  it.each([
    ["/withdraw"],
    ["/withdraw/"],
    ["/withdraw/confirm"],
    ["/method"],
    ["/method/add"],
    ["/profile/info"],
    ["/profile/info/edit"],
    ["/link-mycashback"],
    ["/link-mycashback/callback"],
  ])("given %s > then blocks recording", (pathname) => {
    expect(isSessionReplayBlockedPath(pathname)).toBe(true);
  });

  it.each([
    ["/"],
    ["/home"],
    ["/shops"],
    ["/profile"],
    ["/profile/settings"],
    ["/methodology"],
    ["/link"],
  ])("given %s > then allows recording", (pathname) => {
    expect(isSessionReplayBlockedPath(pathname)).toBe(false);
  });
});

describe("sessionReplayPolicy > sampling", () => {
  it("samples at a deterministic 10%", () => {
    expect(SESSION_REPLAY_SAMPLE_RATE).toBe(0.1);
  });

  it("given the same session id > then returns a stable membership decision", () => {
    const sessionId = "s_test_stable_session_abc";
    const first = isSessionInReplaySample(sessionId);
    const second = isSessionInReplaySample(sessionId);
    expect(first).toBe(second);
  });

  it("given many session ids > then admits roughly one in ten", () => {
    let admitted = 0;
    const total = 1000;
    for (let i = 0; i < total; i += 1) {
      if (isSessionInReplaySample(`s_sample_${i}`)) {
        admitted += 1;
      }
    }
    // Deterministic FNV bucket — expect ~10% with a loose band for hash noise.
    expect(admitted).toBeGreaterThan(60);
    expect(admitted).toBeLessThan(140);
  });

  it("given sampleRate 0 > then never admits", () => {
    expect(isSessionInReplaySample("s_any", 0)).toBe(false);
  });

  it("given sampleRate 1 > then always admits", () => {
    expect(isSessionInReplaySample("s_any", 1)).toBe(true);
  });
});

describe("sessionReplayPolicy > shouldRecordSessionReplay", () => {
  const sampledId = (() => {
    for (let i = 0; i < 500; i += 1) {
      const id = `s_pick_${i}`;
      if (isSessionInReplaySample(id)) return id;
    }
    throw new Error("could not find a sampled session id");
  })();

  const unsampledId = (() => {
    for (let i = 0; i < 500; i += 1) {
      const id = `s_skip_${i}`;
      if (!isSessionInReplaySample(id)) return id;
    }
    throw new Error("could not find an unsampled session id");
  })();

  it("given consent + safe path + sample > then records", () => {
    expect(
      shouldRecordSessionReplay({
        sessionReplayConsent: true,
        pathname: "/shops",
        sessionId: sampledId,
      }),
    ).toBe(true);
  });

  it("given session_replay denied > then does not record", () => {
    expect(
      shouldRecordSessionReplay({
        sessionReplayConsent: false,
        pathname: "/shops",
        sessionId: sampledId,
      }),
    ).toBe(false);
  });

  it("given a blocklisted path > then does not record", () => {
    expect(
      shouldRecordSessionReplay({
        sessionReplayConsent: true,
        pathname: "/withdraw",
        sessionId: sampledId,
      }),
    ).toBe(false);
  });

  it("given an unsampled session > then does not record", () => {
    expect(
      shouldRecordSessionReplay({
        sessionReplayConsent: true,
        pathname: "/shops",
        sessionId: unsampledId,
      }),
    ).toBe(false);
  });

  it("given an empty pathname > then does not record", () => {
    expect(
      shouldRecordSessionReplay({
        sessionReplayConsent: true,
        pathname: "",
        sessionId: sampledId,
      }),
    ).toBe(false);
  });
});
