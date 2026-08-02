import {
  isSupportedCountry,
  parsePhoneNumberFromString,
  type CountryCode,
} from "libphonenumber-js/min";

/**
 * Builds an E.164 phone number from a dial code and locally-entered digits.
 *
 * Thai users type their number with the leading trunk zero ("0812346789");
 * E.164 requires it dropped after the country code ("+66812346789").
 * Exactly one leading zero is stripped — anything beyond that is the
 * user's input to correct, not ours to guess.
 */
export function toPhoneE164(dialCode: string, localDigits: string): string {
  return `${dialCode}${localDigits.replace(/^0/, "")}`;
}

/**
 * Parses a national phone input against the selected country's numbering plan.
 *
 * Firebase accepts E.164 but its error arrives only after an app-verification
 * challenge. Validating here keeps malformed numbers out of that paid/noisy
 * boundary and avoids digit-count guesses that break as soon as the country
 * changes.
 */
export function toValidPhoneE164(
  countryCode: string,
  phoneInput: string,
): string | null {
  const input = phoneInput.trim();
  if (!input || !isSupportedCountry(countryCode)) {
    return null;
  }

  try {
    const phone = parsePhoneNumberFromString(
      input,
      countryCode as CountryCode,
    );
    if (!phone?.isValid() || phone.country !== countryCode) {
      return null;
    }
    return phone.number;
  } catch {
    return null;
  }
}
