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

  it("maps persisted profile fields, ISO country, and ISO birthdate to form values", () => {
    expect(
      mapUserProfileToProfileFormValues({
        _id: "user-a",
        birthdate: "1994-03-14T00:00:00.000Z",
        city: "Mueang Phuket",
        country: "TH",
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
      state: "Phuket",
      username: "Account A",
      zip: "83000",
    });
  });

  it("ignores non-string PII and falls back to the session name", () => {
    // The identity-document case this test also covered is gone: collection of
    // `id_card` / `passport` was withdrawn, so there is nothing to hydrate.
    expect(
      mapUserProfileToProfileFormValues(
        {
          _id: "user-a",
          legal_address: 42 as unknown as string,
          provider: "phone",
          username: null as unknown as string,
        },
        "Session name",
      ),
    ).toMatchObject({
      address: "",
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
