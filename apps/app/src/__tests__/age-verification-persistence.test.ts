import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isOver20,
  planAgeVerificationSubmit,
  resolveStoredAgeVerification,
  toStoredBirthdate,
} from "@mobile/account/ageVerification";
import { persistVerifiedBirthdate } from "@mobile/account/ageVerificationResource";
import {
  getSharedMobileApiClient,
  resetSharedMobileApiClientForTests,
} from "@mobile/api/sharedClient";
import {
  getSharedSessionStore,
  resetSharedSessionStoreForTests,
} from "@mobile/auth/sharedSessionStore";
import type { MobileSessionStore } from "@mobile/auth/session";

vi.mock("@mobile/api/sharedClient", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@mobile/api/sharedClient")>();
  return {
    ...actual,
    getSharedMobileApiClient: vi.fn(),
  };
});

function makeStore(): MobileSessionStore {
  return {
    clearSession: vi.fn(async () => {}),
    getSession: vi.fn(async () => ({ access_token: "token" })),
    setSession: vi.fn(async () => {}),
  };
}

// The age gate is only useful if the answer SURVIVES the visit: the screen used to keep the
// outcome in React state alone, so every return trip re-prompted. These pin the pure decision
// helpers the screen now runs against the persisted `birthdate` on the user doc.
const NOW = new Date("2026-07-25T00:00:00Z");

describe("resolveStoredAgeVerification", () => {
  it("given no stored birthdate > then unverified (ask rather than assume)", () => {
    expect(resolveStoredAgeVerification(undefined, NOW)).toEqual({
      status: "unverified",
    });
    expect(resolveStoredAgeVerification(null, NOW)).toEqual({
      status: "unverified",
    });
    expect(resolveStoredAgeVerification("", NOW)).toEqual({
      status: "unverified",
    });
    expect(resolveStoredAgeVerification("   ", NOW)).toEqual({
      status: "unverified",
    });
  });

  it("given a non-string stored value > then unverified", () => {
    expect(resolveStoredAgeVerification(19900101, NOW)).toEqual({
      status: "unverified",
    });
    expect(
      resolveStoredAgeVerification({ birthdate: "1990-01-01" }, NOW),
    ).toEqual({
      status: "unverified",
    });
  });

  it("given a malformed or impossible stored birthdate > then unverified", () => {
    expect(resolveStoredAgeVerification("not-a-date", NOW)).toEqual({
      status: "unverified",
    });
    // Calendar roll-over must not be silently normalized into a valid date.
    expect(resolveStoredAgeVerification("2000-02-31", NOW)).toEqual({
      status: "unverified",
    });
    expect(resolveStoredAgeVerification("45-13-1990", NOW)).toEqual({
      status: "unverified",
    });
  });

  it("given an ISO stored birthdate well over the gate > then verified with the display date", () => {
    // The backend stores `birthdate` as ISO YYYY-MM-DD (admin writes it with <input type="date">);
    // the app displays DD-MM-YYYY.
    expect(resolveStoredAgeVerification("1990-01-01", NOW)).toEqual({
      birthdate: "01-01-1990",
      status: "verified",
    });
  });

  it("given an ISO datetime stored birthdate > then reads the date part", () => {
    expect(
      resolveStoredAgeVerification("1990-01-01T00:00:00.000Z", NOW),
    ).toEqual({
      birthdate: "01-01-1990",
      status: "verified",
    });
  });

  it("given a DD-MM-YYYY stored birthdate > then verified (legacy display format tolerated)", () => {
    expect(resolveStoredAgeVerification("01-01-1990", NOW)).toEqual({
      birthdate: "01-01-1990",
      status: "verified",
    });
  });

  it("given an under-20 stored birthdate > then unverified", () => {
    expect(resolveStoredAgeVerification("2010-07-25", NOW)).toEqual({
      status: "unverified",
    });
  });

  it("given the exact 20th birthday > then verified (Thai majority is age >= 20)", () => {
    expect(resolveStoredAgeVerification("2006-07-25", NOW)).toEqual({
      birthdate: "25-07-2006",
      status: "verified",
    });
  });

  it("given the day before the 20th birthday > then unverified", () => {
    expect(resolveStoredAgeVerification("2006-07-26", NOW)).toEqual({
      status: "unverified",
    });
  });

  it("given the exact 21st birthday > then verified", () => {
    expect(resolveStoredAgeVerification("2005-07-25", NOW)).toEqual({
      birthdate: "25-07-2005",
      status: "verified",
    });
  });
});

describe("isOver20 (Thai majority gate, age >= 20)", () => {
  it("rejects empty and malformed input", () => {
    expect(isOver20("", NOW)).toBe(false);
    expect(isOver20("not-a-date", NOW)).toBe(false);
  });

  it("accepts age >= 20 and rejects under-20", () => {
    expect(isOver20("01-01-1990", NOW)).toBe(true);
    expect(isOver20("25-07-2006", NOW)).toBe(true);
    expect(isOver20("26-07-2006", NOW)).toBe(false);
    expect(isOver20("01-01-2010", NOW)).toBe(false);
  });
});

describe("toStoredBirthdate", () => {
  it("converts the DD-MM-YYYY field value to the ISO value the backend stores", () => {
    expect(toStoredBirthdate("01-01-1990")).toBe("1990-01-01");
  });

  it("returns an empty string for a malformed field value", () => {
    expect(toStoredBirthdate("nope")).toBe("");
  });
});

describe("planAgeVerificationSubmit", () => {
  const backend = {
    accountDataSource: "backend",
    apiUrl: "https://api.test",
    now: NOW,
  } as const;

  it("given an empty field > then incomplete", () => {
    expect(planAgeVerificationSubmit({ ...backend, birthDate: "  " })).toEqual({
      kind: "incomplete",
    });
  });

  it("given an under-20 birth date > then under-age", () => {
    expect(
      planAgeVerificationSubmit({ ...backend, birthDate: "25-07-2010" }),
    ).toEqual({
      kind: "under-age",
    });
  });

  it("given a valid birth date in backend mode > then persist the ISO value", () => {
    expect(
      planAgeVerificationSubmit({ ...backend, birthDate: "01-01-1990" }),
    ).toEqual({
      kind: "persist",
      storedBirthdate: "1990-01-01",
    });
  });

  it("given fixtures mode > then verify locally (there is no backend to persist to)", () => {
    expect(
      planAgeVerificationSubmit({
        accountDataSource: "fixtures",
        apiUrl: "https://api.test",
        birthDate: "01-01-1990",
        now: NOW,
      }),
    ).toEqual({ kind: "verify-locally" });
  });

  it("given backend mode with no API URL > then verify locally instead of calling nothing", () => {
    expect(
      planAgeVerificationSubmit({
        accountDataSource: "backend",
        apiUrl: "",
        birthDate: "01-01-1990",
        now: NOW,
      }),
    ).toEqual({ kind: "verify-locally" });
  });
});

describe("persistVerifiedBirthdate", () => {
  afterEach(() => {
    resetSharedMobileApiClientForTests();
    resetSharedSessionStoreForTests();
    vi.mocked(getSharedMobileApiClient).mockReset();
  });

  it("given a session > then PUTs the ISO birthdate to /user/profile", async () => {
    await getSharedSessionStore(async () => makeStore());
    const put = vi.fn(async () => ({}));
    vi.mocked(getSharedMobileApiClient).mockResolvedValue({ put } as never);

    await persistVerifiedBirthdate("https://api-staging.gogocash.co", "1990-01-01");

    // `birthdate` is already in the API's SELF_EDITABLE_PROFILE_FIELDS allowlist, so this
    // needs no backend change.
    expect(put).toHaveBeenCalledWith(
      "/user/profile",
      { birthdate: "1990-01-01" },
      undefined,
      undefined,
    );
  });

  it("given no session store > then throws (the caller must surface the failure)", async () => {
    vi.mocked(getSharedMobileApiClient).mockResolvedValue(null);

    await expect(
      persistVerifiedBirthdate("https://api-staging.gogocash.co", "1990-01-01"),
    ).rejects.toThrow("No mobile session store is available.");
  });

  it("given the API rejects > then the error propagates", async () => {
    const put = vi.fn(async () => {
      throw new Error("boom");
    });
    vi.mocked(getSharedMobileApiClient).mockResolvedValue({ put } as never);

    await expect(
      persistVerifiedBirthdate("https://api-staging.gogocash.co", "1990-01-01"),
    ).rejects.toThrow("boom");
  });
});
