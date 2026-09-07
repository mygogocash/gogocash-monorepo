import { describe, expect, it } from "vitest";

import {
  collectProfileSaveErrors,
  type ProfileEditableFields,
} from "@mobile/lib/profileSaveValidation";

const emptyBaseline: ProfileEditableFields = {
  username: "Mock User",
  address: "",
  zip: "",
  birthdate: "",
};

describe("collectProfileSaveErrors (#958 one change = savable)", () => {
  it("given name-only change with empty optional fields > then no errors", () => {
    expect(
      collectProfileSaveErrors(
        { ...emptyBaseline, username: "Kirsah" },
        emptyBaseline,
      ),
    ).toEqual([]);
  });

  it("given dirty invalid zip > then zip error only", () => {
    expect(
      collectProfileSaveErrors(
        { ...emptyBaseline, username: "Kirsah", zip: "123" },
        emptyBaseline,
      ),
    ).toEqual(["Zip Code must be exactly 5 digits."]);
  });

  it("given non-empty invalid birthdate > then birthdate error", () => {
    expect(
      collectProfileSaveErrors(
        { ...emptyBaseline, birthdate: "not-a-date" },
        emptyBaseline,
        new Date("2026-06-02T00:00:00Z"),
      ),
    ).toEqual(["Birthdate must be in DD-MM-YYYY format."]);
  });

  it("given short non-empty address > then address error", () => {
    expect(
      collectProfileSaveErrors(
        { ...emptyBaseline, address: "short" },
        emptyBaseline,
      ),
    ).toEqual(["Address must be at least 10 characters."]);
  });

});
