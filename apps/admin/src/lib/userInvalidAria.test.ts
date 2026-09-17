import { describe, expect, it } from "vitest";
import { isUserInvalid } from "./userInvalidAria";

describe("isUserInvalid", () => {
  it("given no element > then false", () => {
    expect(isUserInvalid(null)).toBe(false);
  });

  it("given an element that matches :user-invalid > then true", () => {
    expect(
      isUserInvalid({ matches: (sel: string) => sel === ":user-invalid" }),
    ).toBe(true);
  });

  it("given an element that does not match > then false", () => {
    expect(isUserInvalid({ matches: () => false })).toBe(false);
  });

  it("given a selector engine that throws > then false", () => {
    expect(
      isUserInvalid({
        matches: () => {
          throw new Error("unsupported selector");
        },
      }),
    ).toBe(false);
  });
});
