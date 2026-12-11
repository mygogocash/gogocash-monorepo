import { Platform } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { StepUpError, type StepUpErrorCode } from "@mobile/auth/addSignInProof";
import {
  LineLoginRedirectStartedError,
  type LineProofInitResult,
} from "@mobile/auth/lineLogin";
import {
  beginLineProofConfirm,
  completeLineProofReturn,
  abandonLineProof,
  isLineProofIntent,
  isLineProofReturn,
  LineProofStartError,
  resetLineProofReturnForTests,
  runLineProofReturnOnce,
  type BeginLineProofDeps,
  type LineProofReturnDeps,
  type LineProofSession,
} from "@mobile/auth/lineProofFlow";
import {
  dropHeldLineProof,
  getHeldLineProof,
  holdLineProof,
  LINE_PROOF_DEFAULT_RETURN_PATH,
  peekLineProofMarker,
  setLineProofPhase,
  setLineWebProofClocksForTests,
  spendLineProofMarker,
  startLineProofMarker,
  type LineProofMarker,
} from "@mobile/auth/lineWebProof";

// #3670 s3c-1: how a LINE-only member confirms it's them on the web. Every
// ordering below is a security rule of the design note, so each is pinned.

const ORIGIN = "https://app.gogocash.co";
const FINAL_URL = `${ORIGIN}/auth/line-callback?intent=proof`;
const T0 = 1_760_000_000_000;

// The browser storage the real marker helpers and clearLineAuthState read, for
// the tests that call abandonLineProof() or the real marker.
function stubBrowserStorage(): Map<string, string> {
  const storage = new Map<string, string>();
  vi.stubGlobal("window", {
    liff: undefined,
    localStorage: {
      getItem: () => null,
      key: () => null,
      length: 0,
      removeItem: () => undefined,
      setItem: () => undefined,
    },
    sessionStorage: {
      getItem: (k: string) => storage.get(k) ?? null,
      key: (i: number) => [...storage.keys()][i] ?? null,
      get length() {
        return storage.size;
      },
      removeItem: (k: string) => void storage.delete(k),
      setItem: (k: string, v: string) => void storage.set(k, v),
    },
  });
  return storage;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function marker(
  phase: "started" | "redeeming",
  overrides: Partial<LineProofMarker> = {},
): LineProofMarker {
  return {
    addId: "phone_add",
    ownerScope: "user-a",
    phase,
    purpose: "phone_add",
    returnPath: "/profile/verify-phone",
    startedAt: T0,
    v: 1,
    ...overrides,
  };
}

describe("isLineProofIntent", () => {
  it.each([
    [{ intent: "proof" }, true],
    [{ intent: ["proof", "link"] }, true],
    [{ intent: " proof " }, true],
    [{ intent: "link" }, false],
    [{ intent: "proofs" }, false],
    [{ intent: "" }, false],
    [{}, false],
  ])("top level %j > %s", (params, expected) => {
    expect(isLineProofIntent(params, ORIGIN)).toBe(expected);
  });

  it.each([
    [`${ORIGIN}/auth/line-callback?intent=proof&callbackUrl=%2Fx`, true],
    [`${ORIGIN}/auth/line-callback/?intent=proof`, true],
    ["/auth/line-callback?intent=proof", true],
    [[`${ORIGIN}/auth/line-callback?intent=proof`, "x"], true],
    [`${ORIGIN}/auth/line-callback?intent=link`, false],
    [`${ORIGIN}/auth/line-callback`, false],
    [`${ORIGIN}/somewhere-else?intent=proof`, false],
    ["https://evil.example/auth/line-callback?intent=proof", false],
    ["//evil.example/auth/line-callback?intent=proof", false],
    ["javascript:alert(1)", false],
    ["not a url at all", false],
    ["", false],
  ])("nested liffRedirectUri %j > %s", (liffRedirectUri, expected) => {
    expect(isLineProofIntent({ liffRedirectUri }, ORIGIN)).toBe(expected);
  });

  it("a sign-in or link callback is never a proof intent", () => {
    expect(
      isLineProofIntent(
        {
          intent: "link",
          liffRedirectUri: `${ORIGIN}/auth/line-callback?intent=link`,
        },
        ORIGIN,
      ),
    ).toBe(false);
    expect(
      isLineProofIntent(
        { liffRedirectUri: `${ORIGIN}/auth/line-callback` },
        ORIGIN,
      ),
    ).toBe(false);
  });
});

describe("isLineProofReturn (what the callback route asks)", () => {
  const PROOF_LIFF = "2008237916-PROOF001";
  const originalOS = Platform.OS;

  afterEach(() => {
    vi.unstubAllEnvs();
    (Platform as { OS: string }).OS = originalOS;
  });

  it("the web, the proof LIFF id set and a proof intent > yes", () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", PROOF_LIFF);
    (Platform as { OS: string }).OS = "web";

    expect(isLineProofReturn({ intent: "proof" }, ORIGIN)).toBe(true);
    expect(
      isLineProofReturn(
        { liffRedirectUri: `${ORIGIN}/auth/line-callback?intent=proof` },
        ORIGIN,
      ),
    ).toBe(true);
  });

  it.each(["ios", "android"])(
    "the %s app, not the web > no, even with the id set and a proof intent (LINE's phone apps confirm in process)",
    (os) => {
      vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", PROOF_LIFF);
      (Platform as { OS: string }).OS = os;

      expect(isLineProofReturn({ intent: "proof" }, ORIGIN)).toBe(false);
    },
  );

  it.each([
    ["not set", undefined],
    ["empty", ""],
    ["only blanks", "   "],
  ])(
    "the proof LIFF id %s > no: with it unset the route is exactly what it was",
    (_name, value) => {
      vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", value as string);
      (Platform as { OS: string }).OS = "web";

      expect(isLineProofReturn({ intent: "proof" }, ORIGIN)).toBe(false);
      expect(
        isLineProofReturn(
          { liffRedirectUri: `${ORIGIN}/auth/line-callback?intent=proof` },
          ORIGIN,
        ),
      ).toBe(false);
    },
  );

  it("a sign-in or link return > no, whatever else is set", () => {
    vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", PROOF_LIFF);
    (Platform as { OS: string }).OS = "web";

    expect(isLineProofReturn({}, ORIGIN)).toBe(false);
    expect(isLineProofReturn({ intent: "link" }, ORIGIN)).toBe(false);
  });
});

describe("beginLineProofConfirm", () => {
  const args = {
    addId: "phone_add",
    ownerScope: "user-a",
    purpose: "phone_add",
    returnPath: "/profile/verify-phone",
  };

  function makeDeps(overrides: Partial<BeginLineProofDeps> = {}) {
    const calls: string[] = [];
    const track =
      <T>(name: string, fn: (...a: never[]) => T) =>
      (...a: never[]) => {
        calls.push(name);
        return fn(...a);
      };
    const deps: BeginLineProofDeps = {
      clearMarker: vi.fn(track("clearMarker", () => undefined)),
      clearState: vi.fn(track("clearState", async () => undefined)),
      isConfigured: vi.fn(track("isConfigured", () => true)),
      startLogin: vi.fn(
        track("startLogin", () =>
          Promise.reject(new LineLoginRedirectStartedError()),
        ),
      ),
      startMarker: vi.fn(
        track("startMarker", () => true),
      ) as unknown as BeginLineProofDeps["startMarker"],
      ...overrides,
    };
    return { calls, deps };
  }

  it("given a tap > then it clears first, writes the marker second, and only then leaves for LINE", async () => {
    const { calls, deps } = makeDeps();

    await expect(beginLineProofConfirm(args, deps)).rejects.toBeInstanceOf(
      LineLoginRedirectStartedError,
    );

    expect(calls).toEqual([
      "isConfigured",
      "clearState",
      "startMarker",
      "startLogin",
    ]);
    // The leave for LINE is not a failure: the marker must stay for the return.
    expect(deps.clearMarker).not.toHaveBeenCalled();
    expect(deps.startMarker).toHaveBeenCalledWith(args);
  });

  it("given the proof LIFF id is not set > then nothing is touched", async () => {
    const { calls, deps } = makeDeps({ isConfigured: vi.fn(() => false) });

    const failure = await beginLineProofConfirm(args, deps).catch((e) => e);

    expect(failure).toBeInstanceOf(LineProofStartError);
    expect(failure.reason).toBe("not-configured");
    expect(calls).toEqual([]);
  });

  it.each(["payout_wallet", "email_password_link", "email_change", "nope"])(
    "given the purpose %s > then it is refused before any state is touched",
    async (purpose) => {
      const { calls, deps } = makeDeps();

      const failure = await beginLineProofConfirm(
        { ...args, purpose },
        deps,
      ).catch((e) => e);

      expect(failure).toBeInstanceOf(LineProofStartError);
      expect(failure.reason).toBe("purpose");
      expect(calls).toEqual(["isConfigured"]);
    },
  );

  it("given the old state cannot be cleared > then nothing starts: no marker, no LINE", async () => {
    const { calls, deps } = makeDeps({
      clearState: vi.fn(async () => {
        throw new AggregateError([new Error("storage")], "partial clear");
      }),
    });

    const failure = await beginLineProofConfirm(args, deps).catch((e) => e);

    expect(failure).toBeInstanceOf(LineProofStartError);
    expect(failure.reason).toBe("clear");
    expect(calls).not.toContain("startMarker");
    expect(calls).not.toContain("startLogin");
  });

  it("given blocked storage > then nothing starts", async () => {
    const { calls, deps } = makeDeps({ startMarker: vi.fn(() => false) });

    const failure = await beginLineProofConfirm(args, deps).catch((e) => e);

    expect(failure).toBeInstanceOf(LineProofStartError);
    expect(failure.reason).toBe("storage");
    expect(calls).not.toContain("startLogin");
  });

  it("given LIFF fails to start for another reason > then the marker is removed and the error is raised", async () => {
    const { deps } = makeDeps({
      startLogin: vi.fn(() =>
        Promise.reject(new Error("LINE SDK failed to load")),
      ),
    });

    await expect(beginLineProofConfirm(args, deps)).rejects.toThrow(
      "LINE SDK failed to load",
    );
    expect(deps.clearMarker).toHaveBeenCalledTimes(1);
  });
});

describe("beginLineProofConfirm with the real state helpers", () => {
  const storage = new Map<string, string>();
  const sessionStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    key: (index: number) => [...storage.keys()][index] ?? null,
    get length() {
      return storage.size;
    },
    removeItem: (key: string) => void storage.delete(key),
    setItem: (key: string, value: string) => void storage.set(key, value),
  };

  beforeEach(() => {
    storage.clear();
    vi.stubEnv("EXPO_PUBLIC_LIFF_PROOF_ID", "2008237916-PROOF001");
    const liff = {
      getAccessToken: vi.fn(),
      init: vi.fn(async () => undefined),
      isLoggedIn: vi.fn(() => false),
      login: vi.fn(),
    };
    vi.stubGlobal("window", {
      liff,
      localStorage: {
        getItem: () => null,
        key: () => null,
        length: 0,
        removeItem: () => undefined,
        setItem: () => undefined,
      },
      location: { href: `${ORIGIN}/profile/info`, origin: ORIGIN },
      sessionStorage,
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("the marker is still there after the redirect starts, because the clear ran before the write (the clear also removes the marker key)", async () => {
    await expect(
      beginLineProofConfirm({
        addId: "phone_add",
        ownerScope: "user-a",
        purpose: "phone_add",
        returnPath: "/profile/verify-phone",
      }),
    ).rejects.toBeInstanceOf(LineLoginRedirectStartedError);

    expect(peekLineProofMarker()).toMatchObject({
      addId: "phone_add",
      ownerScope: "user-a",
      phase: "started",
      purpose: "phone_add",
      returnPath: "/profile/verify-phone",
    });
  });
});

describe("completeLineProofReturn", () => {
  const key = {
    addId: "phone_add",
    ownerScope: "user-a",
    purpose: "phone_add",
  } as const;
  const clocks = { date: T0, mono: 1_000 };
  // What the route read when its module was evaluated.
  const CODE = { arrivedWithReturnParams: true };
  const FINAL = { arrivedWithReturnParams: false };

  function makeDeps(overrides: Partial<LineProofReturnDeps> = {}) {
    const calls: string[] = [];
    const track =
      <T>(name: string, fn: (...a: never[]) => T) =>
      (...a: never[]) => {
        calls.push(name);
        return fn(...a);
      };
    const deps = {
      clearAll: vi.fn(track("clearAll", async () => undefined)),
      hold: vi.fn(
        track("hold", (heldKey: never, proof: never) =>
          holdLineProof(heldKey, proof),
        ),
      ),
      now: vi.fn(() => T0 + 1_000),
      origin: vi.fn(() => ORIGIN),
      peekMarker: vi.fn(track("peekMarker", () => marker("redeeming"))),
      prepareReturn: vi.fn(
        track("prepareReturn", (arrived: boolean) => ({ codeLoad: arrived })),
      ),
      prove: vi.fn(track("prove", async () => ({ reauthProof: "proof-1" }))),
      proofLiffId: vi.fn(() => "2008237916-PROOF001"),
      readSession: vi.fn(
        track("readSession", async () => ({
          backendAccessToken: "jwt-a",
          ownerScope: "user-a",
        })),
      ),
      replaceLocation: vi.fn(track("replaceLocation", () => undefined)),
      runInit: vi.fn(
        track("runInit", async () => ({
          idToken: "line-id-token-1",
          kind: "final" as const,
        })),
      ),
      setAddressBar: vi.fn(track("setAddressBar", () => undefined)),
      setPhase: vi.fn(track("setPhase", () => true)),
      spendMarker: vi.fn(track("spendMarker", () => marker("redeeming"))),
      ...overrides,
    } as unknown as LineProofReturnDeps;
    return { calls, deps };
  }

  beforeEach(() => {
    clocks.date = T0;
    clocks.mono = 1_000;
    setLineWebProofClocksForTests({
      date: () => clocks.date,
      mono: () => clocks.mono,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    setLineWebProofClocksForTests(null);
    dropHeldLineProof();
  });

  describe("a load with no live marker", () => {
    it("sweeps the LIFF state and stops: no LIFF call, no POST, the default return path", async () => {
      const { calls, deps } = makeDeps({ peekMarker: vi.fn(() => null) });

      await expect(completeLineProofReturn(FINAL, deps)).resolves.toEqual({
        kind: "failed",
        purpose: null,
        reason: "expired",
        returnPath: LINE_PROOF_DEFAULT_RETURN_PATH,
      });

      expect(deps.clearAll).toHaveBeenCalledTimes(1);
      expect(deps.runInit).not.toHaveBeenCalled();
      expect(deps.prepareReturn).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
      expect(calls).not.toContain("setPhase");
    });

    it("the proof LIFF id missing mid trip (a rollback) clears everything and never calls LIFF", async () => {
      const { deps } = makeDeps({ proofLiffId: vi.fn(() => "") });

      const result = await completeLineProofReturn(FINAL, deps);

      expect(result).toMatchObject({ kind: "failed", reason: "expired" });
      expect(deps.clearAll).toHaveBeenCalledTimes(1);
      expect(deps.runInit).not.toHaveBeenCalled();
    });
  });

  describe("the code load (the document arrived with LIFF return parameters)", () => {
    const codeLoad = () =>
      makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        prepareReturn: vi.fn(() => ({ codeLoad: true })),
        runInit: vi.fn(async () => ({ kind: "code-load" as const })),
      });

    it("flips the phase to redeeming BEFORE it calls init, then replaces the location once and stops", async () => {
      const { deps } = codeLoad();

      await expect(completeLineProofReturn(CODE, deps)).resolves.toEqual({
        kind: "navigating",
      });

      expect(deps.setPhase).toHaveBeenCalledWith(
        "redeeming",
        expect.any(Number),
      );
      expect(
        (deps.setPhase as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0],
      ).toBeLessThan(
        (deps.runInit as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0],
      );
      expect(deps.runInit).toHaveBeenCalledWith("2008237916-PROOF001", true);
      expect(deps.replaceLocation).toHaveBeenCalledTimes(1);
      expect(deps.replaceLocation).toHaveBeenCalledWith(FINAL_URL);
      expect(deps.prepareReturn).toHaveBeenCalledWith(true);
    });

    it("sets the address bar to the clean path BEFORE it replaces the location, so the final load's referrer holds no liffClientId", async () => {
      const { calls, deps } = codeLoad();

      await completeLineProofReturn(CODE, deps);

      expect(deps.setAddressBar).toHaveBeenCalledTimes(1);
      expect(deps.setAddressBar).toHaveBeenCalledWith(
        "/auth/line-callback?intent=proof",
      );
      expect(calls.indexOf("setAddressBar")).toBeGreaterThan(
        calls.indexOf("runInit"),
      );
      expect(calls.indexOf("setAddressBar")).toBeLessThan(
        calls.indexOf("replaceLocation"),
      );
    });

    it("a code load whose effect runs again after the address bar was cleaned still never spends", async () => {
      const { deps } = codeLoad();

      await completeLineProofReturn(CODE, deps);
      await completeLineProofReturn(CODE, deps);

      expect(deps.spendMarker).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
    });

    it("an address bar that cannot be set does not stop the replace", async () => {
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        prepareReturn: vi.fn(() => ({ codeLoad: true })),
        runInit: vi.fn(async () => ({ kind: "code-load" as const })),
        setAddressBar: vi.fn(() => {
          throw new Error("SecurityError");
        }),
      });

      await expect(completeLineProofReturn(CODE, deps)).resolves.toEqual({
        kind: "navigating",
      });

      expect(deps.replaceLocation).toHaveBeenCalledWith(FINAL_URL);
      expect(deps.clearAll).not.toHaveBeenCalled();
    });

    it("a replace that throws is a cleared failure, not a page that waits for ever", async () => {
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        prepareReturn: vi.fn(() => ({ codeLoad: true })),
        replaceLocation: vi.fn(() => {
          throw new Error("blocked");
        }),
        runInit: vi.fn(async () => ({ kind: "code-load" as const })),
      });

      await expect(completeLineProofReturn(CODE, deps)).resolves.toMatchObject({
        kind: "failed",
        purpose: "phone_add",
        reason: "unavailable",
      });

      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });

    it("never touches the address bar or the location when init rejects, never settles or has no session", async () => {
      const rejecting = makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        runInit: vi.fn(async () => {
          throw new Error("invalid_grant");
        }),
      });

      await completeLineProofReturn(CODE, rejecting.deps);

      expect(rejecting.deps.setAddressBar).not.toHaveBeenCalled();
      expect(rejecting.deps.replaceLocation).not.toHaveBeenCalled();
    });

    it("never spends, posts, clears or holds on a code load, even though init resolved first", async () => {
      const { deps } = codeLoad();

      await completeLineProofReturn(CODE, deps);

      expect(deps.spendMarker).not.toHaveBeenCalled();
      expect(deps.readSession).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
      expect(deps.clearAll).not.toHaveBeenCalled();
      expect(deps.hold).not.toHaveBeenCalled();
    });

    it("a reload of the code load, or a second code load after the phase flip, is not final", async () => {
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => marker("redeeming")),
        prepareReturn: vi.fn(() => ({ codeLoad: true })),
        runInit: vi.fn(async () => ({ kind: "code-load" as const })),
      });

      await expect(completeLineProofReturn(CODE, deps)).resolves.toEqual({
        kind: "navigating",
      });

      expect(deps.spendMarker).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
    });

    it("a slow navigation: init never settles, and nothing clears or posts however long the page waits", async () => {
      vi.useFakeTimers();
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        prepareReturn: vi.fn(() => ({ codeLoad: true })),
        runInit: vi.fn(() => new Promise<never>(() => undefined)),
      });
      let settled = false;
      void completeLineProofReturn(CODE, deps).then(() => {
        settled = true;
      });

      await vi.advanceTimersByTimeAsync(5_000);
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.advanceTimersByTimeAsync(14 * 60_000);

      expect(settled).toBe(false);
      expect(deps.clearAll).not.toHaveBeenCalled();
      expect(deps.replaceLocation).not.toHaveBeenCalled();
      expect(deps.spendMarker).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
      // The flow itself arms no timer: nothing can clear state on one.
      expect(vi.getTimerCount()).toBe(0);
    });

    it("init rejects > then it fails closed at once: cleared, nothing replaced, nothing spent", async () => {
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        prepareReturn: vi.fn(() => ({ codeLoad: true })),
        runInit: vi.fn(async () => {
          throw new Error("invalid_grant");
        }),
      });

      await expect(completeLineProofReturn(CODE, deps)).resolves.toMatchObject({
        kind: "failed",
        purpose: "phone_add",
        reason: "expired",
        returnPath: "/profile/verify-phone",
      });

      expect(deps.clearAll).toHaveBeenCalledTimes(1);
      expect(deps.replaceLocation).not.toHaveBeenCalled();
      expect(deps.spendMarker).not.toHaveBeenCalled();
    });

    it("the phase cannot be written (blocked storage) > then init is never called", async () => {
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        prepareReturn: vi.fn(() => ({ codeLoad: true })),
        setPhase: vi.fn(() => false),
      });

      await expect(completeLineProofReturn(CODE, deps)).resolves.toMatchObject({
        kind: "failed",
        reason: "expired",
      });

      expect(deps.runInit).not.toHaveBeenCalled();
      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });
  });

  describe("the final load (the document arrived without return parameters, phase redeeming)", () => {
    it("spends the marker only after init resolved with a session, posts once, clears, then holds the proof", async () => {
      const { calls, deps } = makeDeps();

      const result = await completeLineProofReturn(FINAL, deps);

      expect(result).toEqual({
        kind: "proof",
        returnPath: "/profile/verify-phone",
      });
      expect(calls.indexOf("runInit")).toBeLessThan(
        calls.indexOf("spendMarker"),
      );
      expect(calls.indexOf("spendMarker")).toBeLessThan(calls.indexOf("prove"));
      expect(calls.indexOf("prove")).toBeLessThan(calls.indexOf("clearAll"));
      // clearLineAuthState also drops a held proof, so the new one is held after it.
      expect(calls.indexOf("clearAll")).toBeLessThan(calls.indexOf("hold"));
      expect(deps.prove).toHaveBeenCalledTimes(1);
      expect(deps.prove).toHaveBeenCalledWith({
        backendAccessToken: "jwt-a",
        lineIdToken: "line-id-token-1",
        purpose: "phone_add",
      });
      expect(getHeldLineProof(key)).toBe("proof-1");
    });

    it.each([
      ["social_link", "social_link:facebook"],
      ["telegram_link", "telegram_link"],
      ["minipay_link", "minipay_link"],
      ["line_link", "line_link"],
    ] as const)(
      "a %s trip posts that purpose and holds the proof for that add only",
      async (purpose, addId) => {
        const trip = marker("redeeming", { addId, purpose });
        const { deps } = makeDeps({
          peekMarker: vi.fn(() => trip),
          spendMarker: vi.fn(() => trip),
        });

        await expect(
          completeLineProofReturn(FINAL, deps),
        ).resolves.toMatchObject({ kind: "proof" });

        expect(deps.prove).toHaveBeenCalledWith(
          expect.objectContaining({ purpose }),
        );
        expect(getHeldLineProof({ addId, ownerScope: "user-a", purpose })).toBe(
          "proof-1",
        );
        // Not the phone add's key: the purpose and the add come from the marker.
        expect(getHeldLineProof(key)).toBeNull();
      },
    );

    it("the proof is held only for the add that started it, and the ID token goes nowhere but the one POST", async () => {
      const { deps } = makeDeps();

      await completeLineProofReturn(FINAL, deps);

      expect(getHeldLineProof({ ...key, addId: "other" })).toBeNull();
      expect(getHeldLineProof({ ...key, ownerScope: "user-b" })).toBeNull();
      const everyOtherCall = [
        deps.clearAll,
        deps.hold,
        deps.peekMarker,
        deps.replaceLocation,
        deps.runInit,
        deps.setPhase,
        deps.spendMarker,
        deps.readSession,
      ].flatMap((fn) => (fn as ReturnType<typeof vi.fn>).mock.calls);
      expect(JSON.stringify(everyOtherCall)).not.toContain("line-id-token-1");
    });

    it("a final load never sets the address bar or replaces the location", async () => {
      const { deps } = makeDeps();

      await completeLineProofReturn(FINAL, deps);

      expect(deps.prepareReturn).toHaveBeenCalledWith(false);
      expect(deps.setAddressBar).not.toHaveBeenCalled();
      expect(deps.replaceLocation).not.toHaveBeenCalled();
    });

    it("a marker still in phase started is not a return at all: cleared, no init, no POST", async () => {
      const { deps } = makeDeps({ peekMarker: vi.fn(() => marker("started")) });

      // Phase started with no return parameters is neither a code load nor a final load.
      await expect(completeLineProofReturn(FINAL, deps)).resolves.toMatchObject(
        {
          kind: "failed",
          reason: "expired",
        },
      );

      expect(deps.runInit).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });

    it("init rejects (LIFF has no session) > then it fails closed with no spend and no POST", async () => {
      const { deps } = makeDeps({
        runInit: vi.fn(async () => {
          throw new Error("no session");
        }),
      });

      await expect(completeLineProofReturn(FINAL, deps)).resolves.toMatchObject(
        {
          kind: "failed",
          reason: "expired",
        },
      );

      expect(deps.spendMarker).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });

    it("another tab spent the marker first > then this load calls nothing", async () => {
      const { deps } = makeDeps({ spendMarker: vi.fn(() => null) });

      await expect(completeLineProofReturn(FINAL, deps)).resolves.toMatchObject(
        {
          kind: "failed",
          reason: "expired",
        },
      );

      expect(deps.prove).not.toHaveBeenCalled();
      expect(deps.hold).not.toHaveBeenCalled();
    });

    it("run twice (a reload, a second tab) > then the server is asked once", async () => {
      let live: LineProofMarker | null = marker("redeeming");
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => live),
        spendMarker: vi.fn(() => {
          const spent = live;
          live = null;
          return spent;
        }),
      });

      await completeLineProofReturn(FINAL, deps);
      await completeLineProofReturn(FINAL, deps);

      expect(deps.prove).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["no session", async () => null],
      [
        "another account",
        async () => ({ backendAccessToken: "jwt-b", ownerScope: "user-b" }),
      ],
    ])(
      "%s > then no POST, the marker stays spent, everything is cleared, and the member is told the session ended",
      async (_name, readSession) => {
        const { deps } = makeDeps({ readSession: vi.fn(readSession) });

        await expect(
          completeLineProofReturn(FINAL, deps),
        ).resolves.toMatchObject({
          kind: "failed",
          reason: "session",
        });

        expect(deps.spendMarker).toHaveBeenCalledTimes(1);
        expect(deps.prove).not.toHaveBeenCalled();
        expect(deps.clearAll).toHaveBeenCalledTimes(1);
        expect(deps.hold).not.toHaveBeenCalled();
      },
    );

    it("the account changed while the POST was in flight > then the proof is dropped, not held", async () => {
      const sessions = [
        { backendAccessToken: "jwt-a", ownerScope: "user-a" },
        { backendAccessToken: "jwt-b", ownerScope: "user-b" },
      ];
      const { deps } = makeDeps({
        readSession: vi.fn(async () => sessions.shift() ?? null),
      });

      await expect(completeLineProofReturn(FINAL, deps)).resolves.toMatchObject(
        {
          kind: "failed",
          reason: "session",
        },
      );

      expect(deps.hold).not.toHaveBeenCalled();
      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });

    it("a null ID token (openid missing on the proof app) > then no POST and the member is told to ask support", async () => {
      const { deps } = makeDeps({
        runInit: vi.fn(async () => ({ idToken: null, kind: "final" as const })),
      });

      await expect(completeLineProofReturn(FINAL, deps)).resolves.toMatchObject(
        {
          kind: "failed",
          purpose: "phone_add",
          reason: "cannot-confirm",
        },
      );

      expect(deps.prove).not.toHaveBeenCalled();
      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });

    it.each<[StepUpErrorCode, string]>([
      ["FRESH_SIGN_IN_REQUIRED", "expired"],
      ["SESSION_REAUTH_REQUIRED", "session"],
      ["SIGN_IN_MISMATCH", "mismatch"],
      ["SUPPORT_REQUIRED", "cannot-confirm"],
      ["PROOF_METHOD_NOT_AVAILABLE", "cannot-confirm"],
      ["PROOF_METHOD_REQUIRED", "cannot-confirm"],
      ["AUTH_SERVICE_UNAVAILABLE", "unavailable"],
      ["STEP_UP_FAILED", "unavailable"],
      // Retrying cannot help until the Terms are accepted, so it has its own words.
      ["TERMS_REACCEPTANCE_REQUIRED", "terms"],
    ])(
      "the server answers %s > then the member sees %s, once, with no second login and nothing held",
      async (code, reason) => {
        const { deps } = makeDeps({
          prove: vi.fn(async () => {
            throw new StepUpError(code, 400);
          }),
        });

        await expect(
          completeLineProofReturn(FINAL, deps),
        ).resolves.toMatchObject({
          kind: "failed",
          reason,
        });

        expect(deps.prove).toHaveBeenCalledTimes(1);
        expect(deps.clearAll).toHaveBeenCalledTimes(1);
        expect(deps.hold).not.toHaveBeenCalled();
        expect(deps.replaceLocation).not.toHaveBeenCalled();
      },
    );

    it("an error that is not a step-up error is a retry, never a leak of its message", async () => {
      const { deps } = makeDeps({
        prove: vi.fn(async () => {
          throw new Error("secret detail line-id-token-1");
        }),
      });

      const result = await completeLineProofReturn(FINAL, deps);

      expect(result).toMatchObject({ kind: "failed", reason: "unavailable" });
      expect(JSON.stringify(result)).not.toContain("line-id-token-1");
    });

    it("the clear fails after a good POST > then the proof is not held, because tokens may be left at rest", async () => {
      const { deps } = makeDeps({
        clearAll: vi.fn(async () => {
          throw new AggregateError([new Error("storage")], "partial clear");
        }),
      });

      await expect(completeLineProofReturn(FINAL, deps)).resolves.toMatchObject(
        {
          kind: "failed",
          reason: "unavailable",
        },
      );

      expect(deps.hold).not.toHaveBeenCalled();
      expect(getHeldLineProof(key)).toBeNull();
    });

    it.each([
      [
        "the marker cannot be read",
        {
          peekMarker: vi.fn(() => {
            throw new Error("storage");
          }),
        },
        null,
      ],
      [
        "the marker cannot be spent",
        {
          spendMarker: vi.fn(() => {
            throw new Error("storage");
          }),
        },
        "phone_add",
      ],
      [
        "the session store throws",
        {
          readSession: vi.fn(async () => {
            throw new Error("store");
          }),
        },
        "phone_add",
      ],
    ])(
      "when %s > then it is still a cleared failure, never a page that waits for ever",
      async (_name, overrides, purpose) => {
        const { deps } = makeDeps(overrides as Partial<LineProofReturnDeps>);

        await expect(
          completeLineProofReturn(FINAL, deps),
        ).resolves.toMatchObject({
          kind: "failed",
          purpose,
          reason: "unavailable",
        });

        expect(deps.clearAll).toHaveBeenCalledTimes(1);
        expect(deps.prove).not.toHaveBeenCalled();
        expect(deps.hold).not.toHaveBeenCalled();
      },
    );

    it("the held proof is refused (empty) after a good clear > then it is a failure and the clear is not repeated", async () => {
      const { deps } = makeDeps({ hold: vi.fn(() => false) });

      await expect(completeLineProofReturn(FINAL, deps)).resolves.toMatchObject(
        {
          kind: "failed",
          reason: "unavailable",
        },
      );

      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });

    it("the flow arms no timer of its own", async () => {
      vi.useFakeTimers();
      const { deps } = makeDeps();

      await completeLineProofReturn(FINAL, deps);

      expect(vi.getTimerCount()).toBe(0);
    });
  });

  describe("once per document", () => {
    beforeEach(() => {
      resetLineProofReturnForTests();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      resetLineProofReturnForTests();
    });

    it("a second call in the same document gets the same run back, so the flow cannot start twice", async () => {
      const { deps } = makeDeps();

      const first = runLineProofReturnOnce(FINAL, deps);
      const second = runLineProofReturnOnce(FINAL, deps);

      expect(second).toBe(first);
      await first;
      expect(deps.peekMarker).toHaveBeenCalledTimes(1);
      expect(deps.prove).toHaveBeenCalledTimes(1);
    });

    it("a remount while the code load's init is still pending does not start a second init", async () => {
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        runInit: vi.fn(() => new Promise<never>(() => undefined)),
      });

      void runLineProofReturnOnce(CODE, deps);
      void runLineProofReturnOnce(CODE, deps);
      await Promise.resolve();

      expect(deps.runInit).toHaveBeenCalledTimes(1);
      expect(deps.setPhase).toHaveBeenCalledTimes(1);
    });

    it("Start again ends this document's run for good: asking again gets 'expired' at once, with no second init and no second marker read", async () => {
      stubBrowserStorage();
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        runInit: vi.fn(() => new Promise<never>(() => undefined)),
      });
      void runLineProofReturnOnce(CODE, deps);
      await vi.waitFor(() => expect(deps.runInit).toHaveBeenCalledTimes(1));

      await abandonLineProof();
      const again = await runLineProofReturnOnce(CODE, deps);
      vi.unstubAllGlobals();

      expect(again).toEqual({
        kind: "failed",
        purpose: null,
        reason: "expired",
        returnPath: LINE_PROOF_DEFAULT_RETURN_PATH,
      });
      expect(deps.runInit).toHaveBeenCalledTimes(1);
      expect(deps.peekMarker).toHaveBeenCalledTimes(1);
      expect(deps.setPhase).toHaveBeenCalledTimes(1);
    });
  });

  describe("Start again while a run is still in flight", () => {
    beforeEach(() => {
      resetLineProofReturnForTests();
      stubBrowserStorage();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      resetLineProofReturnForTests();
    });

    it("a code load whose init settles after Start again replaces nothing, sets no address bar and clears once more", async () => {
      const init = deferred<LineProofInitResult>();
      const { deps } = makeDeps({
        peekMarker: vi.fn(() => marker("started")),
        runInit: vi.fn(() => init.promise),
      });
      const run = completeLineProofReturn(CODE, deps);
      await vi.waitFor(() => expect(deps.runInit).toHaveBeenCalledTimes(1));

      await abandonLineProof();
      init.resolve({ kind: "code-load" });

      await expect(run).resolves.toMatchObject({
        kind: "failed",
        reason: "expired",
      });
      expect(deps.setAddressBar).not.toHaveBeenCalled();
      expect(deps.replaceLocation).not.toHaveBeenCalled();
      // LIFF may have written its tokens after the Start again clear ran.
      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });

    it("a final load whose init settles after Start again spends nothing, posts nothing and clears once more", async () => {
      const init = deferred<LineProofInitResult>();
      const { deps } = makeDeps({ runInit: vi.fn(() => init.promise) });
      const run = completeLineProofReturn(FINAL, deps);
      await vi.waitFor(() => expect(deps.runInit).toHaveBeenCalledTimes(1));

      await abandonLineProof();
      init.resolve({ idToken: "line-id-token-1", kind: "final" });

      await expect(run).resolves.toMatchObject({ kind: "failed" });
      expect(deps.spendMarker).not.toHaveBeenCalled();
      expect(deps.prove).not.toHaveBeenCalled();
      expect(deps.hold).not.toHaveBeenCalled();
      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });

    it("Start again while the session is being read after the spend > no POST", async () => {
      const session = deferred<LineProofSession | null>();
      const { deps } = makeDeps({ readSession: vi.fn(() => session.promise) });
      const run = completeLineProofReturn(FINAL, deps);
      await vi.waitFor(() => expect(deps.readSession).toHaveBeenCalledTimes(1));

      await abandonLineProof();
      session.resolve({ backendAccessToken: "jwt-a", ownerScope: "user-a" });

      await expect(run).resolves.toMatchObject({ kind: "failed" });
      expect(deps.prove).not.toHaveBeenCalled();
      expect(deps.hold).not.toHaveBeenCalled();
      expect(deps.clearAll).toHaveBeenCalledTimes(1);
    });

    it("Start again while the POST is in flight > the proof it returns is dropped, never held", async () => {
      const post = deferred<{ reauthProof: string }>();
      const { deps } = makeDeps({ prove: vi.fn(() => post.promise) });
      const run = completeLineProofReturn(FINAL, deps);
      await vi.waitFor(() => expect(deps.prove).toHaveBeenCalledTimes(1));

      await abandonLineProof();
      post.resolve({ reauthProof: "proof-1" });

      await expect(run).resolves.toMatchObject({ kind: "failed" });
      expect(deps.hold).not.toHaveBeenCalled();
      expect(getHeldLineProof(key)).toBeNull();
    });

    it("Start again while the clear after a good POST is pending > the proof is not held", async () => {
      const clear = deferred<void>();
      const { deps } = makeDeps();
      (deps.clearAll as ReturnType<typeof vi.fn>).mockImplementationOnce(
        () => clear.promise,
      );
      const run = completeLineProofReturn(FINAL, deps);
      await vi.waitFor(() => expect(deps.clearAll).toHaveBeenCalledTimes(1));

      await abandonLineProof();
      clear.resolve();

      await expect(run).resolves.toMatchObject({ kind: "failed" });
      expect(deps.hold).not.toHaveBeenCalled();
      expect(getHeldLineProof(key)).toBeNull();
    });

    it("a run that starts after Start again is not affected by it", async () => {
      await abandonLineProof();
      const { deps } = makeDeps();

      await expect(completeLineProofReturn(FINAL, deps)).resolves.toEqual({
        kind: "proof",
        returnPath: "/profile/verify-phone",
      });
      expect(deps.hold).toHaveBeenCalledTimes(1);
      expect(getHeldLineProof(key)).toBe("proof-1");
    });
  });

  describe("a skewed device clock", () => {
    beforeEach(() => {
      stubBrowserStorage();
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    // The server decides freshness from the token's own `iat`. The client reads
    // the device date only for the marker's 15 minutes, which decides "start
    // again" and never refuses a token.
    it.each([
      ["60 seconds slow", -60_000],
      ["4 minutes fast", 240_000],
    ])(
      "%s > the real marker is still live, the token is posted once and the proof is held",
      async (_name, skew) => {
        startLineProofMarker(
          {
            addId: "phone_add",
            ownerScope: "user-a",
            purpose: "phone_add",
            returnPath: "/profile/verify-phone",
          },
          T0,
        );
        setLineProofPhase("redeeming", T0);
        const { deps } = makeDeps({
          now: vi.fn(() => T0 + skew),
          peekMarker: (now: number) => peekLineProofMarker(now),
          spendMarker: (now: number) => spendLineProofMarker(now),
        });

        await expect(completeLineProofReturn(FINAL, deps)).resolves.toEqual({
          kind: "proof",
          returnPath: "/profile/verify-phone",
        });

        expect(deps.prove).toHaveBeenCalledTimes(1);
        expect(getHeldLineProof(key)).toBe("proof-1");
      },
    );
  });
});
