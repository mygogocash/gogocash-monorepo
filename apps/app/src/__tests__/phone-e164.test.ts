import {
  getCountryCallingCode,
  isSupportedCountry,
  type CountryCode,
} from "libphonenumber-js/min";
import { describe, expect, it } from "vitest";
import {
  toPhoneE164,
  toValidPhoneE164,
} from "../auth/phoneE164";
import { webAuthPage } from "../design/webDesignParity";

describe("phone sign-in country list", () => {
  it("given Laos, a launch market > then it can sign in with +856", () => {
    expect(webAuthPage.countries).toContainEqual({
      code: "LA",
      dialCode: "+856",
      flag: "🇱🇦",
      label: "Laos",
    });
  });

  it("given every listed country > then its dial code is the calling code its numbering plan uses", () => {
    // toValidPhoneE164 validates against `code`, and the OTP is sent to
    // `dialCode` + digits: a mismatch would validate one country and text another.
    for (const country of webAuthPage.countries) {
      expect(isSupportedCountry(country.code), country.code).toBe(true);
      expect(country.dialCode, country.code).toBe(
        `+${getCountryCallingCode(country.code as CountryCode)}`,
      );
    }
  });
});

describe("toPhoneE164", () => {
  it("given Thai local number with leading 0 > strips it", () => {
    expect(toPhoneE164("+66", "0812346789")).toBe("+66812346789");
  });

  it("given local digits without leading 0 > passes through", () => {
    expect(toPhoneE164("+66", "812346789")).toBe("+66812346789");
  });

  it("normalizes the reported 063 and 63 forms to the same Thai E.164 number", () => {
    expect(toPhoneE164("+66", "0631234567")).toBe("+66631234567");
    expect(toPhoneE164("+66", "631234567")).toBe("+66631234567");
  });

  it("given multiple leading zeros > strips only one", () => {
    expect(toPhoneE164("+66", "00812346789")).toBe("+660812346789");
  });
});

describe("toValidPhoneE164", () => {
  it("validates and normalizes Thai national numbers before Firebase sees them", () => {
    expect(toValidPhoneE164("TH", "081 234 6789")).toBe("+66812346789");
    expect(toValidPhoneE164("TH", "812346789")).toBe("+66812346789");
  });

  it("rejects the nine-digit Thai trunk-zero input that becomes too short in E.164", () => {
    expect(toValidPhoneE164("TH", "081234678")).toBeNull();
  });

  it("uses the selected country's numbering plan instead of a Thai digit-count rule", () => {
    expect(toValidPhoneE164("SG", "8123 4567")).toBe("+6581234567");
    expect(toValidPhoneE164("CN", "138 1234 5678")).toBe("+8613812345678");
    expect(toValidPhoneE164("SG", "0812346789")).toBeNull();
  });

  it("toValidPhoneE164 > given a Lao 020 mobile > then normalizes it to +856", () => {
    expect(toValidPhoneE164("LA", "020 2345 6789")).toBe("+8562023456789");
    expect(toValidPhoneE164("LA", "2023456789")).toBe("+8562023456789");
    expect(toValidPhoneE164("LA", "2012345")).toBeNull();
    expect(toValidPhoneE164("LA", "+66812346789")).toBeNull();
  });

  it("rejects empty, malformed, and impossible values", () => {
    expect(toValidPhoneE164("TH", "")).toBeNull();
    expect(toValidPhoneE164("TH", "not-a-phone")).toBeNull();
    expect(toValidPhoneE164("TH", "12345")).toBeNull();
  });

  it("toValidPhoneE164 > given an unsupported country code > then rejects before Firebase", () => {
    expect(toValidPhoneE164("ZZ", "0812346789")).toBeNull();
    expect(toValidPhoneE164("", "0812346789")).toBeNull();
  });

  it("toValidPhoneE164 > given a number valid for another country > then rejects the selected-country mismatch", () => {
    // Singapore mobile is valid as +65, but must not pass when the picker is TH.
    expect(toValidPhoneE164("TH", "+6581234567")).toBeNull();
    expect(toValidPhoneE164("SG", "+66812346789")).toBeNull();
  });
});
