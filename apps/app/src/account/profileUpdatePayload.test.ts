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
 * Only CHANGED fields are sent. The form never hydrates legal_address or zip
 * from the profile, so they start empty for a member who already has them
 * stored — sending the whole form would blank real data on every save.
 *
 * `id_card` / `passport` used to be part of this mapping. Collection of both was
 * withdrawn, so the payload no longer carries them at all.
 */
describe("buildProfileUpdatePayload", () => {
  it("given nothing changed > then the payload is empty and no request is worth making", () => {
    const values = baseline({ username: "Ana" });
    expect(buildProfileUpdatePayload(values, values)).toEqual({});
  });

  it("never sends an untouched empty field, so stored data cannot be blanked", () => {
    // A member with a saved legal_address / zip opens the form: those inputs
    // render empty because nothing hydrates them.
    const payload = buildProfileUpdatePayload(
      baseline({ username: "Ana" }),
      baseline({ username: "Bee" }),
    );
    expect(payload).toEqual({ username: "Ana" });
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

  it("converts the DD-MM-YYYY display birthdate to canonical ISO", () => {
    expect(
      buildProfileUpdatePayload(baseline({ birthdate: "02-05-1990" }), empty),
    ).toEqual({ birthdate: "1990-05-02" });
  });

  it("normalizes validated zip values before storage", () => {
    expect(
      buildProfileUpdatePayload(baseline({ zip: "50 000" }), empty),
    ).toEqual({ zip: "50000" });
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
