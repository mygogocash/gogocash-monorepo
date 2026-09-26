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
