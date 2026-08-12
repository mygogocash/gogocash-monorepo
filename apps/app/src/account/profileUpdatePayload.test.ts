import { describe, expect, it } from "vitest";

import {
  buildProfileUpdatePayload,
  type ProfileFormValues,
} from "./profileUpdatePayload";

const empty: ProfileFormValues = {
  address: "",
  birthdate: "",
  city: "",
  country: "",
  idNumber: "",
  idType: "national",
  state: "",
  username: "",
  zip: "",
};

const baseline = (over: Partial<ProfileFormValues> = {}): ProfileFormValues => ({
  ...empty,
  ...over,
});

/**
 * Saving Personal Information. Two properties matter more than the mapping:
 *
 * 1. Only CHANGED fields are sent. The form never hydrates id_card,
 *    legal_address or zip from the profile, so they start empty for a member
 *    who already has them stored — sending the whole form would blank real KYC
 *    data on every save.
 * 2. The ID number lands in id_card or passport depending on the chosen type,
 *    and switching type clears the other one, so a stale national ID cannot
 *    survive behind a passport.
 */
describe("buildProfileUpdatePayload", () => {
  it("given nothing changed > then the payload is empty and no request is worth making", () => {
    const values = baseline({ username: "Ana" });
    expect(buildProfileUpdatePayload(values, values)).toEqual({});
  });

  it("never sends an untouched empty field, so stored data cannot be blanked", () => {
    // A member with a saved id_card / legal_address / zip opens the form: those
    // inputs render empty because nothing hydrates them.
    const payload = buildProfileUpdatePayload(
      baseline({ username: "Ana" }),
      baseline({ username: "Bee" }),
    );
    expect(payload).toEqual({ username: "Ana" });
    expect(payload).not.toHaveProperty("id_card");
    expect(payload).not.toHaveProperty("legal_address");
    expect(payload).not.toHaveProperty("zip");
  });

  it("maps the street address to legal_address, not address", () => {
    // `address` is a separate, older field; PDPA erasure clears legal_address
    // together with state/city/zip, which is this form's group.
    const payload = buildProfileUpdatePayload(
      baseline({ address: "12 Sukhumvit" }),
      empty,
    );
    expect(payload).toEqual({ legal_address: "12 Sukhumvit" });
  });

  it("maps the region fields straight through", () => {
    const payload = buildProfileUpdatePayload(
      baseline({
        city: "Mueang Chiang Mai",
        country: "Thailand",
        state: "Chiang Mai",
        zip: "50000",
      }),
      empty,
    );
    expect(payload).toEqual({
      city: "Mueang Chiang Mai",
      country: "Thailand",
      state: "Chiang Mai",
      zip: "50000",
    });
  });

  it("given the national type > then the number goes to id_card and passport is cleared", () => {
    const payload = buildProfileUpdatePayload(
      baseline({ idNumber: "1234567890123", idType: "national" }),
      empty,
    );
    expect(payload).toEqual({ id_card: "1234567890123", passport: "" });
  });

  it("given the passport type > then the number goes to passport and id_card is cleared", () => {
    const payload = buildProfileUpdatePayload(
      baseline({ idNumber: "AB1234567", idType: "passport" }),
      empty,
    );
    expect(payload).toEqual({ id_card: "", passport: "AB1234567" });
  });

  it("given only the type switched with no number typed > then nothing is sent", () => {
    // Switching the radio alone must not clear a stored id the form never saw.
    const payload = buildProfileUpdatePayload(
      baseline({ idType: "passport" }),
      baseline({ idType: "national" }),
    );
    expect(payload).toEqual({});
  });

  it("moves a hydrated national ID to passport when only the selected type changes", () => {
    const payload = buildProfileUpdatePayload(
      baseline({ idNumber: "1234567890123", idType: "passport" }),
      baseline({ idNumber: "1234567890123", idType: "national" }),
    );

    expect(payload).toEqual({
      id_card: "",
      passport: "1234567890123",
    });
  });

  it("moves a hydrated passport to national ID when only the selected type changes", () => {
    const payload = buildProfileUpdatePayload(
      baseline({ idNumber: "1234567890123", idType: "national" }),
      baseline({ idNumber: "1234567890123", idType: "passport" }),
    );

    expect(payload).toEqual({
      id_card: "1234567890123",
      passport: "",
    });
  });

  it("converts the DD-MM-YYYY display birthdate to canonical ISO", () => {
    expect(
      buildProfileUpdatePayload(baseline({ birthdate: "02-05-1990" }), empty),
    ).toEqual({ birthdate: "1990-05-02" });
  });

  it("normalizes validated national ID and zip values before storage", () => {
    expect(
      buildProfileUpdatePayload(
        baseline({
          idNumber: "1-2345-67890-12-3",
          idType: "national",
          zip: "50 000",
        }),
        empty,
      ),
    ).toEqual({
      id_card: "1234567890123",
      passport: "",
      zip: "50000",
    });
  });

  it("sends a cleared value when the user deliberately empties a field they had filled", () => {
    const payload = buildProfileUpdatePayload(
      baseline({ zip: "" }),
      baseline({ zip: "50000" }),
    );
    expect(payload).toEqual({ zip: "" });
  });

  it("trims whitespace so a stray space is not stored as a change", () => {
    expect(
      buildProfileUpdatePayload(
        baseline({ username: " Ana " }),
        baseline({ username: "Ana" }),
      ),
    ).toEqual({});
  });
});
