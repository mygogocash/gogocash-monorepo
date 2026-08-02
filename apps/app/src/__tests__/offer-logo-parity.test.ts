import { describe, expect, it } from "vitest";

import { resolvePublicOfferLogo as resolveApi } from "../../../api/src/offer/offer-logo.util";
import { resolvePublicOfferLogo as resolveApp } from "@mobile/api/offerLogo";

/**
 * The card-logo algorithm is intentionally duplicated: the API needs it at runtime
 * (its container never loads @gogocash/contracts, which is types-only there), while
 * the customer app needs it in the Metro bundle. Extracting it would mean a new
 * runtime-loadable workspace package plus Dockerfile changes — tracked separately.
 *
 * Until then this suite is the guard: the two copies must agree on every row shape,
 * because a divergence means the same brand renders a different logo on web/native
 * than the API reports. Add a case here whenever either resolver changes.
 */
const CASES: Array<{ name: string; offer: Record<string, string> }> = [
  {
    name: "https desktop upload beats a distinct circle",
    offer: {
      logo_desktop: "https://cdn.example/square.png",
      logo_circle: "https://cdn.example/circle.png",
      logo: "https://cdn.example/legacy.png",
    },
  },
  {
    name: "fresh https desktop upload beats a stale Drive circle",
    offer: {
      logo_desktop: "https://cdn.example/new-square.png",
      logo_circle: "1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt",
      logo: "https://cdn.example/legacy.png",
    },
  },
  {
    name: "wide brand cover on circle with no banner loses to the square upload",
    offer: {
      logo_desktop: "https://cdn.example/klook-square.webp",
      logo_circle: "https://cdn.example/klook-cover-1200x410.webp",
      banner: "",
      banner_mobile: "",
    },
  },
  {
    name: "Drive desktop with circle drifted from banner by a query string skips the circle",
    offer: {
      logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
      logo_circle: "https://cdn.example/wide.png?v=2",
      banner: "https://cdn.example/wide.png",
    },
  },
  {
    name: "Drive desktop with circle drifted from banner_mobile by a query string skips the circle",
    offer: {
      logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
      logo_circle: "https://cdn.example/wide-m.png?w=640",
      banner_mobile: "https://cdn.example/wide-m.png",
    },
  },
  {
    name: "Drive desktop with a genuinely different circle prefers the circle",
    offer: {
      logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
      logo_circle: "https://cdn.example/circle.png?v=2",
      banner: "https://cdn.example/wide.png",
    },
  },
  {
    name: "distinct Drive thumbnail ids on the same path stay distinct",
    offer: {
      logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
      logo_circle:
        "https://drive.google.com/thumbnail?id=square-file-id&sz=w640",
      banner: "https://drive.google.com/thumbnail?id=wide-file-id&sz=w1200",
    },
  },
  {
    name: "same Drive thumbnail id ignores only the resize hint",
    offer: {
      logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
      logo_circle: "https://drive.google.com/thumbnail?id=wide-file-id&sz=w640",
      banner: "https://drive.google.com/thumbnail?id=wide-file-id&sz=w1200",
    },
  },
  {
    name: "legacy Drive desktop with a square Drive circle prefers the circle",
    offer: {
      logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
      logo_mobile: "18iIB4WEVP0PJT_CYx1gXPOpTVR9RHqr8",
      logo_circle: "1-E-4vVMZ4tDP40tALPoT4os05xBkl6Zt",
      banner: "1kt8YWX3F7lWXfNcdfFK4SeCqygFoikc_",
      logo: "https://img.involve.asia/ia_logo/shopee.png",
    },
  },
  {
    name: "bare Drive circle that duplicates the banner falls through to legacy",
    offer: {
      logo_desktop: "1hrgmesQO-P7YzsZDefUT3pyLOj-VYqJu",
      logo_circle: "1kt8YWX3F7lWXfNcdfFK4SeCqygFoikc_",
      banner: "1kt8YWX3F7lWXfNcdfFK4SeCqygFoikc_",
      logo: "https://img.involve.asia/ia_logo/shopee.png",
    },
  },
  {
    name: "all public logo aliases that duplicate the cover are rejected",
    offer: {
      logo_desktop: "https://media.gogocash.co/brand-banners/wide.webp",
      logo_mobile:
        "https://media.gogocash.co/brand-banners/wide.webp?width=512",
      logo_circle: "https://media.gogocash.co/brand-banners/wide.webp",
      logo: "https://media.gogocash.co/brand-banners/wide.webp",
      banner: "https://media.gogocash.co/brand-banners/wide.webp",
    },
  },
  {
    name: "legacy involve logo only",
    offer: { logo: "https://involve/legacy.png" },
  },
  {
    name: "mobile only",
    offer: { logo_mobile: "https://cdn.example/mobile.png" },
  },
  { name: "every field empty", offer: {} },
];

describe("offerLogo parity > api resolvePublicOfferLogo vs app resolvePublicOfferLogo", () => {
  it.each(CASES)("$name", ({ offer }) => {
    // The API returns "" for "no logo"; the app returns undefined. Normalize the
    // empty sentinel so the comparison is about which ref was chosen.
    expect(resolveApp(offer)).toBe(resolveApi(offer) || undefined);
  });
});
