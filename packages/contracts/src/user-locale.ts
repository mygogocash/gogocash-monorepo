/**
 * The locale a member reads GoGoCash in, as persisted on `User.locale`.
 *
 * SCOPED TO SHIPPED CATALOGS. `country-registry.ts` also carries identity-only
 * locale packs (`fil`, `lo`, `id`, `ms`) for Country OS Phase 4 — those have no
 * translation catalog in this binary, so persisting one would make the server
 * render a language nothing can display. This list must equal the `shipped`
 * subset of `COUNTRY_LOCALE_PACKS` and the customer app's `SUPPORTED_LOCALES`
 * (apps/app/src/i18n/locales.ts); a spec pins that equality so widening one
 * without the others is a red build rather than a silent English fallback.
 *
 * NOT `User.market` and NOT `User.country`. Market is the server-derived
 * currency lane (changing it is a support action, because it moves an account
 * between THB and USD); country is the ISO-2 identity. This field only answers
 * "which language do we write to this member in", so the member may change it
 * freely.
 */
export const USER_LOCALES = ["en", "th", "vi"] as const;

export type UserLocale = (typeof USER_LOCALES)[number];

/**
 * The locale an account reads in when it has never told us.
 *
 * Load-bearing for the migration: every user document predating `User.locale`
 * carries no value at all, and `normalizeUserLocale(undefined)` must resolve
 * here so those accounts keep receiving English with no backfill pass.
 */
export const DEFAULT_USER_LOCALE: UserLocale = "en";

export function isUserLocale(value: unknown): value is UserLocale {
  return (
    typeof value === "string" &&
    (USER_LOCALES as readonly string[]).includes(value)
  );
}

/**
 * Coerce anything — a stored value, a request body, a device tag — into a
 * locale the copy catalogs can actually render.
 *
 * Accepts a region-tagged tag (`th-TH`, `vi_VN`, `en-US`) by taking the primary
 * subtag, because that is the shape `expo-localization` and `Accept-Language`
 * hand us. Anything unrecognised resolves to `DEFAULT_USER_LOCALE` rather than
 * throwing: an unknown locale must degrade to English, never fail a money-path
 * notification.
 */
export function normalizeUserLocale(
  value: string | null | undefined,
): UserLocale {
  if (typeof value !== "string") {
    return DEFAULT_USER_LOCALE;
  }
  const primary = value.trim().toLowerCase().split(/[-_]/)[0];
  return isUserLocale(primary) ? primary : DEFAULT_USER_LOCALE;
}

/** Body of `PATCH /user/locale`. */
export type UpdateUserLocaleRequest = {
  locale: UserLocale;
};

/**
 * Response of `PATCH /user/locale` — the locale now persisted on the account.
 *
 * Echoed back rather than answering 204 so a client can tell that the server
 * normalised its request (an older app sending a locale this build does not
 * ship) instead of assuming the write landed verbatim.
 */
export type UpdateUserLocaleResponse = {
  locale: UserLocale;
};
