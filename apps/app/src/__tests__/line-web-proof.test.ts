import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clearLineProofMarker,
  clearPhoneAddLineGate,
  dropHeldLineProof,
  getHeldLineProof,
  holdLineProof,
  isHeldLineProofFreshForSms,
  LINE_PROOF_DEFAULT_RETURN_PATH,
  LINE_PROOF_HELD_MAX_MS,
  LINE_PROOF_MARKER_KEY,
  LINE_PROOF_MARKER_MAX_AGE_MS,
  LINE_PROOF_SMS_WINDOW_MS,
  LINE_WEB_PROOF_PURPOSES,
  peekLineProofMarker,
  peekPhoneAddLineGate,
  requestPhoneAddLineGate,
  setLineProofPhase,
  setLineWebProofClocksForTests,
  spendLineProofMarker,
  startLineProofMarker,
  type LineHeldProofKey,
} from "@mobile/auth/lineWebProof";

// #3670 s3c-1: the non-secret marker that crosses the redirect to LINE, and the
// proof held in memory after the return. Both are pure and take their clocks as
// arguments, so every boundary below is exact.

const T0 = 1_760_000_000_000;

const goodMarker = {
  addId: "phone_add",
  ownerScope: "user-a",
  purpose: "phone_add",
  returnPath: "/profile/verify-phone",
};

function createMemoryStorage(): Storage & { writes: string[] } {
  const values = new Map<string, string>();
  const writes: string[] = [];
  return {
    clear: () => values.clear(),
    getItem: (key: string) => values.get(key) ?? null,
    key: (index: number) => [...values.keys()][index] ?? null,
    get length() {
      return values.size;
    },
    removeItem: (key: string) => {
      values.delete(key);
    },
    setItem: (key: string, value: string) => {
      writes.push(key);
      values.set(key, value);
    },
    writes,
  };
}

let session: ReturnType<typeof createMemoryStorage>;
let local: ReturnType<typeof createMemoryStorage>;

beforeEach(() => {
  session = createMemoryStorage();
  local = createMemoryStorage();
  vi.stubGlobal("window", { localStorage: local, sessionStorage: session });
});

afterEach(() => {
  vi.unstubAllGlobals();
  setLineWebProofClocksForTests(null);
  dropHeldLineProof();
});

describe("the pending marker", () => {
  it("startLineProofMarker > given a tap > then it stores one non-secret record in sessionStorage", () => {
    expect(startLineProofMarker(goodMarker, T0)).toBe(true);

    const stored = JSON.parse(session.getItem(LINE_PROOF_MARKER_KEY) ?? "null");
    // Exactly these fields: no token, proof, code or number can ride along.
    expect(Object.keys(stored).sort()).toEqual([
      "addId",
      "ownerScope",
      "phase",
      "purpose",
      "returnPath",
      "startedAt",
      "v",
    ]);
    expect(stored).toEqual({
      ...goodMarker,
      phase: "started",
      startedAt: T0,
      v: 1,
    });
    expect(local.writes).toEqual([]);
  });

  it("peekLineProofMarker > is a peek: every proof return can read it and it stays", () => {
    startLineProofMarker(goodMarker, T0);

    expect(peekLineProofMarker(T0 + 1_000)).toMatchObject(goodMarker);
    expect(peekLineProofMarker(T0 + 2_000)).toMatchObject(goodMarker);
    expect(session.getItem(LINE_PROOF_MARKER_KEY)).not.toBeNull();
  });

  it("setLineProofPhase > the code load flips started to redeeming and keeps the original start time", () => {
    startLineProofMarker(goodMarker, T0);

    expect(setLineProofPhase("redeeming", T0 + 5_000)).toBe(true);

    expect(peekLineProofMarker(T0 + 6_000)).toMatchObject({
      ...goodMarker,
      phase: "redeeming",
      startedAt: T0,
    });
  });

  it("setLineProofPhase > no live marker means no phase change", () => {
    expect(setLineProofPhase("redeeming", T0)).toBe(false);
    expect(session.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
  });

  it("spendLineProofMarker > reads then deletes, so a second spend finds nothing (single flight)", () => {
    startLineProofMarker(goodMarker, T0);
    setLineProofPhase("redeeming", T0 + 1_000);

    expect(spendLineProofMarker(T0 + 2_000)).toMatchObject({
      ...goodMarker,
      phase: "redeeming",
    });
    expect(session.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
    expect(spendLineProofMarker(T0 + 3_000)).toBeNull();
  });

  it("spendLineProofMarker > a record that cannot be deleted is not spent, so single flight fails closed", () => {
    const values = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => values.get(key) ?? null,
        removeItem: () => {
          throw new Error("blocked");
        },
        setItem: (key: string, value: string) => void values.set(key, value),
      },
    });
    expect(startLineProofMarker(goodMarker, T0)).toBe(true);

    expect(spendLineProofMarker(T0 + 1)).toBeNull();
  });

  it("peekLineProofMarker > is live at 15 minutes and ignored one millisecond later, and the stale record is removed", () => {
    startLineProofMarker(goodMarker, T0);

    expect(LINE_PROOF_MARKER_MAX_AGE_MS).toBe(15 * 60_000);
    expect(
      peekLineProofMarker(T0 + LINE_PROOF_MARKER_MAX_AGE_MS),
    ).not.toBeNull();
    expect(
      peekLineProofMarker(T0 + LINE_PROOF_MARKER_MAX_AGE_MS + 1),
    ).toBeNull();
    expect(session.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
  });

  it("spendLineProofMarker > an expired marker is not spent as a live one", () => {
    startLineProofMarker(goodMarker, T0);

    expect(
      spendLineProofMarker(T0 + LINE_PROOF_MARKER_MAX_AGE_MS + 1),
    ).toBeNull();
  });

  it.each([
    ["not json", "{"],
    ["wrong version", JSON.stringify({ ...stored(), v: 2 })],
    ["unknown phase", JSON.stringify({ ...stored(), phase: "done" })],
    [
      "unknown purpose",
      JSON.stringify({ ...stored(), purpose: "payout_wallet" }),
    ],
    ["empty owner", JSON.stringify({ ...stored(), ownerScope: "" })],
    [
      "owner over 256 characters",
      JSON.stringify({ ...stored(), ownerScope: "x".repeat(257) }),
    ],
    ["bad add id", JSON.stringify({ ...stored(), addId: "a b" })],
    ["empty add id", JSON.stringify({ ...stored(), addId: "" })],
    [
      "start time not a number",
      JSON.stringify({ ...stored(), startedAt: "now" }),
    ],
    ["start time not finite", '{"v":1,"startedAt":1e999}'],
    [
      // Valid in every other field, so only the finite check can refuse it. JSON
      // reads 1e999 as Infinity, and an Infinity start time would never expire.
      "start time not finite on an otherwise valid record",
      JSON.stringify(stored()).replace(
        `"startedAt":${T0}`,
        '"startedAt":1e999',
      ),
    ],
    ["an array", "[]"],
    ["null", "null"],
  ])(
    "peekLineProofMarker > a malformed record is refused and removed (%s)",
    (_name, raw) => {
      session.setItem(LINE_PROOF_MARKER_KEY, raw);

      expect(peekLineProofMarker(T0 + 1)).toBeNull();
      expect(session.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
    },
  );

  it("startLineProofMarker > only the web LINE purposes are allowed", () => {
    expect([...LINE_WEB_PROOF_PURPOSES].sort()).toEqual([
      "line_link",
      "minipay_link",
      "phone_add",
      "social_link",
      "telegram_link",
    ]);
    for (const purpose of LINE_WEB_PROOF_PURPOSES) {
      clearLineProofMarker();
      expect(startLineProofMarker({ ...goodMarker, purpose }, T0)).toBe(true);
    }
    for (const purpose of [
      "payout_wallet",
      "email_password_link",
      "email_change",
      "",
      "unknown",
    ]) {
      clearLineProofMarker();
      expect(startLineProofMarker({ ...goodMarker, purpose }, T0)).toBe(false);
      expect(session.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
    }
  });

  it.each([
    "https://evil.example/steal",
    "//evil.example/steal",
    "/\\evil.example",
    "javascript:alert(1)",
    "",
  ])(
    "startLineProofMarker > a hostile return path (%s) is stored as the default path",
    (returnPath) => {
      expect(startLineProofMarker({ ...goodMarker, returnPath }, T0)).toBe(
        true,
      );

      // Sanitised when written: the stored record already holds the safe path,
      // so reading it back is not what makes it safe.
      expect(
        JSON.parse(session.getItem(LINE_PROOF_MARKER_KEY) ?? "{}").returnPath,
      ).toBe(LINE_PROOF_DEFAULT_RETURN_PATH);
      expect(peekLineProofMarker(T0 + 1)?.returnPath).toBe(
        LINE_PROOF_DEFAULT_RETURN_PATH,
      );
    },
  );

  it("peekLineProofMarker > a return path tampered with in storage is sanitised again when used", () => {
    session.setItem(
      LINE_PROOF_MARKER_KEY,
      JSON.stringify({ ...stored(), returnPath: "https://evil.example/x" }),
    );

    expect(peekLineProofMarker(T0 + 1)?.returnPath).toBe(
      LINE_PROOF_DEFAULT_RETURN_PATH,
    );
  });

  it("startLineProofMarker > refuses an owner scope that is empty or too long, or an add id that is not a plain token", () => {
    expect(startLineProofMarker({ ...goodMarker, ownerScope: "" }, T0)).toBe(
      false,
    );
    expect(
      startLineProofMarker({ ...goodMarker, ownerScope: "x".repeat(257) }, T0),
    ).toBe(false);
    expect(startLineProofMarker({ ...goodMarker, addId: "a b" }, T0)).toBe(
      false,
    );
    expect(
      startLineProofMarker({ ...goodMarker, addId: "a".repeat(65) }, T0),
    ).toBe(false);
    expect(session.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
  });

  it("startLineProofMarker > blocked storage means nothing starts", () => {
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: () => null,
        removeItem: () => undefined,
        setItem: () => {
          throw new Error("QuotaExceededError");
        },
      },
    });

    expect(startLineProofMarker(goodMarker, T0)).toBe(false);
    expect(peekLineProofMarker(T0)).toBeNull();
    expect(() => clearLineProofMarker()).not.toThrow();
  });

  it("peekLineProofMarker > no window means no marker", () => {
    vi.stubGlobal("window", undefined);

    expect(peekLineProofMarker(T0)).toBeNull();
    expect(startLineProofMarker(goodMarker, T0)).toBe(false);
  });

  it("clearLineProofMarker > removes the record", () => {
    startLineProofMarker(goodMarker, T0);

    clearLineProofMarker();

    expect(session.getItem(LINE_PROOF_MARKER_KEY)).toBeNull();
  });

  function stored() {
    return {
      ...goodMarker,
      phase: "started",
      startedAt: T0,
      v: 1,
    };
  }
});

describe("the held proof", () => {
  const key: LineHeldProofKey = {
    addId: "phone_add",
    ownerScope: "user-a",
    purpose: "phone_add",
  };
  const clocks = { date: T0, mono: 10_000 };

  beforeEach(() => {
    clocks.date = T0;
    clocks.mono = 10_000;
    setLineWebProofClocksForTests({
      date: () => clocks.date,
      mono: () => clocks.mono,
    });
  });

  it("holdLineProof > given a proof for an add > then only that add can read it, and reading does not spend it", () => {
    expect(holdLineProof(key, "proof-1")).toBe(true);

    expect(getHeldLineProof(key)).toBe("proof-1");
    expect(getHeldLineProof(key)).toBe("proof-1");
  });

  it("getHeldLineProof > is bound to the purpose, the add and the account, and a wrong ask does not spend it", () => {
    const facebook: LineHeldProofKey = {
      addId: "social_link:facebook",
      ownerScope: "user-a",
      purpose: "social_link",
    };
    holdLineProof(facebook, "proof-fb");

    // T15: a proof for Facebook is not given to the next Google tap.
    expect(
      getHeldLineProof({ ...facebook, addId: "social_link:google" }),
    ).toBeNull();
    expect(getHeldLineProof({ ...facebook, purpose: "phone_add" })).toBeNull();
    expect(getHeldLineProof({ ...facebook, ownerScope: "user-b" })).toBeNull();
    expect(getHeldLineProof(facebook)).toBe("proof-fb");
  });

  it("holdLineProof > a new proof replaces the old one, and an empty proof is refused", () => {
    holdLineProof(key, "proof-1");
    holdLineProof({ ...key, addId: "other" }, "proof-2");

    expect(getHeldLineProof(key)).toBeNull();
    expect(getHeldLineProof({ ...key, addId: "other" })).toBe("proof-2");
    expect(holdLineProof(key, "")).toBe(false);
    expect(holdLineProof(key, "   ")).toBe(false);
    expect(getHeldLineProof({ ...key, addId: "other" })).toBe("proof-2");
  });

  it("getHeldLineProof > is dropped 9.5 minutes after receipt on the monotonic clock", () => {
    expect(LINE_PROOF_HELD_MAX_MS).toBe(570_000);
    holdLineProof(key, "proof-1");

    clocks.mono += LINE_PROOF_HELD_MAX_MS - 1;
    expect(getHeldLineProof(key)).toBe("proof-1");

    clocks.mono += 1;
    expect(getHeldLineProof(key)).toBeNull();
  });

  it("getHeldLineProof > is dropped 9.5 minutes after receipt on the device date, even when the monotonic clock stood still", () => {
    holdLineProof(key, "proof-1");

    clocks.date += LINE_PROOF_HELD_MAX_MS - 1;
    expect(getHeldLineProof(key)).toBe("proof-1");

    clocks.date += 1;
    expect(getHeldLineProof(key)).toBeNull();
  });

  it("getHeldLineProof > a device date set back does not keep a proof alive past the monotonic limit", () => {
    holdLineProof(key, "proof-1");

    clocks.mono += LINE_PROOF_HELD_MAX_MS;
    clocks.date -= 60 * 60_000;

    expect(getHeldLineProof(key)).toBeNull();
  });

  it("getHeldLineProof > a dropped proof stays gone", () => {
    holdLineProof(key, "proof-1");
    clocks.mono += LINE_PROOF_HELD_MAX_MS;
    expect(getHeldLineProof(key)).toBeNull();

    clocks.mono -= LINE_PROOF_HELD_MAX_MS;
    expect(getHeldLineProof(key)).toBeNull();
  });

  it("dropHeldLineProof > forgets it at once", () => {
    holdLineProof(key, "proof-1");

    dropHeldLineProof();

    expect(getHeldLineProof(key)).toBeNull();
  });

  it("holdLineProof > the proof lives in memory only: nothing is written to either storage", () => {
    holdLineProof(key, "proof-secret-value");
    getHeldLineProof(key);

    expect(session.writes).toEqual([]);
    expect(local.writes).toEqual([]);
    expect(
      [...Array(session.length).keys()].map((index) => session.key(index)),
    ).toEqual([]);
  });

  it("isHeldLineProofFreshForSms > allows SMS only inside 3 minutes on monotonic and date clocks while keeping the proof held until 9.5 minutes", () => {
    expect(LINE_PROOF_SMS_WINDOW_MS).toBe(3 * 60_000);
    holdLineProof(key, "proof-1");

    clocks.mono += LINE_PROOF_SMS_WINDOW_MS - 1;
    expect(isHeldLineProofFreshForSms(key)).toBe(true);

    // At 3 minutes on monotonic clock: SMS is blocked, but an already-sent SMS
    // can still finish linking because the held proof survives until 9.5m.
    clocks.mono += 1;
    expect(isHeldLineProofFreshForSms(key)).toBe(false);
    expect(getHeldLineProof(key)).toBe("proof-1");

    // Wrong owner / addId / purpose also returns false without dropping it.
    holdLineProof(key, "proof-2");
    expect(
      isHeldLineProofFreshForSms({ ...key, ownerScope: "user-b" }),
    ).toBe(false);
    expect(isHeldLineProofFreshForSms(key)).toBe(true);

    // Device date reaching 3 minutes blocks SMS even if monotonic clock stood still.
    clocks.date += LINE_PROOF_SMS_WINDOW_MS;
    expect(isHeldLineProofFreshForSms(key)).toBe(false);
    expect(getHeldLineProof(key)).toBe("proof-2");

    // Passing 9.5 minutes on either clock drops the held proof completely.
    clocks.date += LINE_PROOF_HELD_MAX_MS - LINE_PROOF_SMS_WINDOW_MS;
    expect(isHeldLineProofFreshForSms(key)).toBe(false);
    expect(getHeldLineProof(key)).toBeNull();
  });

  it("requestPhoneAddLineGate > scopes the forced-gate flag to ownerScope and clears on dropHeldLineProof or clearPhoneAddLineGate", () => {
    requestPhoneAddLineGate("user-a", { expired: true });
    expect(peekPhoneAddLineGate("user-a")).toEqual({ expired: true });
    expect(peekPhoneAddLineGate("user-b")).toBeNull();

    clearPhoneAddLineGate();
    expect(peekPhoneAddLineGate("user-a")).toBeNull();

    requestPhoneAddLineGate("user-a", { expired: false });
    expect(peekPhoneAddLineGate("user-a")).toEqual({ expired: false });
    dropHeldLineProof();
    expect(peekPhoneAddLineGate("user-a")).toBeNull();
    expect(session.writes).toEqual([]);
    expect(local.writes).toEqual([]);
  });
});
