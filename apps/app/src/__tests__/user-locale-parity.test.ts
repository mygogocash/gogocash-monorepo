import { COUNTRY_LOCALE_PACKS, USER_LOCALES } from "@gogocash/contracts";
import { describe, expect, it } from "vitest";

import { SUPPORTED_LOCALES } from "@mobile/i18n/locales";

// Three lists have to agree or a member gets a language nothing can render:
// `USER_LOCALES` is what the API PERSISTS on `User.locale`, `SUPPORTED_LOCALES` is
// what this app can DISPLAY, and the `shipped` subset of `COUNTRY_LOCALE_PACKS` is
// what actually has a translation catalog. The registry deliberately also carries
// identity-only packs (fil/lo/id/ms) for a later Country OS phase, so the dangerous
// direction is widening the persistable list to match the registry wholesale —
// that stores a locale the server then renders as nothing.
describe("user locale parity", () => {
  it("given the persistable locales > then they equal what the app can display", () => {
    expect([...USER_LOCALES]).toEqual([...SUPPORTED_LOCALES]);
  });

  it("given the persistable locales > then they equal the SHIPPED catalog packs only", () => {
    const shipped = COUNTRY_LOCALE_PACKS.filter((pack) => pack.shipped).map(
      (pack) => pack.id,
    );
    expect([...USER_LOCALES]).toEqual(shipped);
  });

  it("given an identity-only pack > then it is NOT persistable", () => {
    const unshipped = COUNTRY_LOCALE_PACKS.filter((pack) => !pack.shipped).map(
      (pack) => pack.id,
    );
    for (const id of unshipped) {
      expect(USER_LOCALES as readonly string[]).not.toContain(id);
    }
  });
});
