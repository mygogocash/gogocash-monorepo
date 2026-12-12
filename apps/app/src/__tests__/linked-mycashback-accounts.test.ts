import { describe, expect, it } from "vitest";

import {
  maskMyCashbackContact,
  normalizeLinkedMyCashbackAccounts,
  resolveLinkedMyCashbackAccountsQueryKey,
} from "@mobile/account/linkedMyCashbackAccounts";

describe("maskMyCashbackContact (#957)", () => {
  it("given a phone > then keeps the last 4 digits", () => {
    expect(maskMyCashbackContact({ phoneNumber: "+66812345678" })).toBe("***5678");
    expect(maskMyCashbackContact({ phoneNumber: "0812345678" })).toBe("***5678");
  });

  it("given only an email > then masks the local part", () => {
    expect(maskMyCashbackContact({ email: "app.member@example.net" })).toBe(
      "a***@example.net",
    );
  });

  it("given neither contact > then returns a generic mask", () => {
    expect(maskMyCashbackContact({})).toBe("***");
  });
});

describe("normalizeLinkedMyCashbackAccounts (#957)", () => {
  it("given unlinked payload (userMyCashback null) > then returns []", () => {
    expect(
      normalizeLinkedMyCashbackAccounts({ userMyCashback: null, user: {} }),
    ).toEqual([]);
  });

  it("given linked MyCashback docs > then maps id + masked contact", () => {
    expect(
      normalizeLinkedMyCashbackAccounts({
        userMyCashback: [
          {
            _id: "665f0a1b2c3d4e5f67890123",
            phoneNumber: "+66812345678",
            email: "keep@example.com",
          },
          {
            id: "665f0a1b2c3d4e5f67890124",
            email: "second@example.com",
          },
        ],
      }),
    ).toEqual([
      { id: "665f0a1b2c3d4e5f67890123", masked: "***5678" },
      { id: "665f0a1b2c3d4e5f67890124", masked: "s***@example.com" },
    ]);
  });

  it("given malformed payload > then returns [] (fail closed)", () => {
    expect(normalizeLinkedMyCashbackAccounts(null)).toEqual([]);
    expect(normalizeLinkedMyCashbackAccounts("nope")).toEqual([]);
    expect(normalizeLinkedMyCashbackAccounts({ userMyCashback: [{}] })).toEqual(
      [],
    );
  });
});

describe("linked MyCashback account cache ownership", () => {
  it("uses different keys for A and B so cached linked contacts cannot cross accounts", () => {
    const keyA = resolveLinkedMyCashbackAccountsQueryKey(
      "https://api.example.com",
      { accessToken: "backend-user-a", accountId: "user-a" },
    );
    const keyB = resolveLinkedMyCashbackAccountsQueryKey(
      "https://api.example.com",
      { accessToken: "backend-user-b", accountId: "user-b" },
    );

    expect(keyA).not.toEqual(keyB);
  });
});
