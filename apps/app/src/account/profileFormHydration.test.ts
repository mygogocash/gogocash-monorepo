import { describe, expect, it } from "vitest";

import {
  mapUserProfileToProfileFormValues,
  resolveOwnedProfileFormValues,
} from "./profileFormHydration";
import type { MobileSession } from "@mobile/auth/session";

describe("profile form hydration", () => {
  it("accepts a response captured for the active account", () => {
    const session = {
      _id: "user-a",
      access_token: "token-a",
    } as MobileSession;
    expect(
      resolveOwnedProfileFormValues(
        {
          data: {
            _id: "user-a",
            city: "Mueang Phuket",
            provider: "phone",
          },
          requestIdentity: { accessToken: "token-a", accountId: "user-a" },
          status: "ready",
        },
        session,
      )?.values.city,
    ).toBe("Mueang Phuket");
  });

  it("maps persisted KYC fields, ISO country, and ISO birthdate to form values", () => {
    expect(
      mapUserProfileToProfileFormValues({
        _id: "user-a",
        birthdate: "1994-03-14T00:00:00.000Z",
        city: "Mueang Phuket",
        country: "TH",
        id_card: "1234567890123",
        legal_address: "12 Account A Road",
        provider: "phone",
        state: "Phuket",
        username: "Account A",
        zip: "83000",
      }),
    ).toEqual({
      address: "12 Account A Road",
      birthdate: "14-03-1994",
      city: "Mueang Phuket",
      country: "Thailand",
      idNumber: "1234567890123",
      idType: "national",
      state: "Phuket",
      username: "Account A",
      zip: "83000",
    });
  });

  it("uses passport when no national ID exists and ignores non-string PII", () => {
    expect(
      mapUserProfileToProfileFormValues(
        {
          _id: "user-a",
          legal_address: 42 as unknown as string,
          passport: "AB1234567",
          provider: "phone",
          username: null as unknown as string,
        },
        "Session name",
      ),
    ).toMatchObject({
      address: "",
      idNumber: "AB1234567",
      idType: "passport",
      username: "Session name",
    });
  });

  it("rejects a profile response captured for another account", () => {
    const session = {
      _id: "user-b",
      access_token: "token-b",
    } as MobileSession;
    expect(
      resolveOwnedProfileFormValues(
        {
          data: { _id: "user-a", provider: "phone", username: "Account A" },
          requestIdentity: { accessToken: "token-a", accountId: "user-a" },
          status: "ready",
        },
        session,
      ),
    ).toBeNull();
  });

  it("rejects a response whose document id disagrees with its request owner", () => {
    const session = {
      _id: "user-a",
      access_token: "token-a",
    } as MobileSession;
    expect(
      resolveOwnedProfileFormValues(
        {
          data: { _id: "user-b", provider: "phone", username: "Account B" },
          requestIdentity: { accessToken: "token-a", accountId: "user-a" },
          status: "ready",
        },
        session,
      ),
    ).toBeNull();
  });
});
