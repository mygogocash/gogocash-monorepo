import { afterEach, describe, expect, it, vi } from "vitest";

/*
 * Ids that must not be guessable come from the platform CSPRNG. On web,
 * expo-crypto's randomUUID calls `crypto.randomUUID()` directly, which older
 * engines (Safari before 15.4, Chrome before 92, the LINE in-app browser on
 * those iOS versions) and insecure origins do not have — but they all have
 * `crypto.getRandomValues`. The helper must fall back to it instead of
 * throwing.
 */

const UUID_V4 =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

async function loadWith(cryptoModule: Record<string, unknown>) {
  vi.resetModules();
  vi.doMock("expo-crypto", () => cryptoModule);
  return import("@mobile/security/secureRandomId");
}

afterEach(() => {
  vi.doUnmock("expo-crypto");
  vi.resetModules();
});

describe("secureRandomUUID", () => {
  it("given randomUUID > then returns it", async () => {
    const { secureRandomUUID } = await loadWith({
      randomUUID: () => "0b7c8f4e-2d1a-4c3b-9e8f-1a2b3c4d5e6f",
      getRandomBytes: () => {
        throw new Error("not reached");
      },
    });
    expect(secureRandomUUID()).toBe("0b7c8f4e-2d1a-4c3b-9e8f-1a2b3c4d5e6f");
  });

  it("given randomUUID is missing > then builds a v4 UUID from getRandomValues", async () => {
    const { secureRandomUUID } = await loadWith({
      randomUUID: () => {
        throw new TypeError("crypto.randomUUID is not a function");
      },
      getRandomBytes: (count: number) =>
        Uint8Array.from({ length: count }, (_, i) => (i * 37 + 11) & 0xff),
    });
    const id = secureRandomUUID();
    expect(id).toMatch(UUID_V4);
  });

  it("given no CSPRNG at all > then throws rather than inventing a weak id", async () => {
    const { secureRandomUUID } = await loadWith({
      randomUUID: () => {
        throw new TypeError("crypto.randomUUID is not a function");
      },
      getRandomBytes: () => {
        throw new TypeError("crypto.getRandomValues is not a function");
      },
    });
    expect(() => secureRandomUUID()).toThrow();
  });
});

describe("generateConsentId", () => {
  const SERVER_SHAPE = /^c_[A-Za-z0-9]{2,24}_[A-Za-z0-9]{6,80}$/;

  it("given randomUUID is missing > then still matches the server's consent-id shape", async () => {
    const { consentIdEntropy } = await loadWith({
      randomUUID: () => {
        throw new TypeError("crypto.randomUUID is not a function");
      },
      getRandomBytes: (count: number) =>
        Uint8Array.from({ length: count }, (_, i) => (i * 53 + 7) & 0xff),
    });
    expect(`c_${Date.now().toString(36)}_${consentIdEntropy()}`).toMatch(
      SERVER_SHAPE,
    );
  });

  it("given no CSPRNG at all > then the consent id is still produced", async () => {
    const { consentIdEntropy } = await loadWith({
      randomUUID: () => {
        throw new TypeError("crypto.randomUUID is not a function");
      },
      getRandomBytes: () => {
        throw new TypeError("crypto.getRandomValues is not a function");
      },
    });
    expect(`c_${Date.now().toString(36)}_${consentIdEntropy()}`).toMatch(
      SERVER_SHAPE,
    );
  });
});

describe("analyticsIdEntropy", () => {
  /*
   * Analytics session and journey ids (CodeQL js/insecure-randomness, alerts
   * #303 and #304) must not come from Math.random. With no CSPRNG at all they
   * fall back to a time-and-counter value that is unique in this process.
   */
  it("given a CSPRNG > then returns 32 hex characters", async () => {
    const { analyticsIdEntropy } = await loadWith({
      randomUUID: () => "0b7c8f4e-2d1a-4c3b-9e8f-1a2b3c4d5e6f",
      getRandomBytes: () => {
        throw new Error("not reached");
      },
    });
    expect(analyticsIdEntropy()).toBe("0b7c8f4e2d1a4c3b9e8f1a2b3c4d5e6f");
  });

  it("given no CSPRNG at all > then never calls Math.random and stays unique", async () => {
    const { analyticsIdEntropy } = await loadWith({
      randomUUID: () => {
        throw new TypeError("crypto.randomUUID is not a function");
      },
      getRandomBytes: () => {
        throw new TypeError("crypto.getRandomValues is not a function");
      },
    });
    const random = vi.spyOn(Math, "random");
    // Freeze both clocks so only the counter can keep the ids apart.
    const now = vi.spyOn(Date, "now").mockReturnValue(1_765_000_000_000);
    const perf = vi.spyOn(performance, "now").mockReturnValue(1234.5);
    try {
      const ids = new Set(
        Array.from({ length: 50 }, () => analyticsIdEntropy()),
      );
      expect(ids.size).toBe(50);
      for (const id of ids) expect(id).toMatch(/^[a-z0-9]{6,80}$/);
      expect(random).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
      now.mockRestore();
      perf.mockRestore();
    }
  });
});
