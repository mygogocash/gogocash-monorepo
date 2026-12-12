import { useState } from "react";

import { useLocale } from "@mobile/i18n/LocaleProvider";

/** The two languages a bilingual legal page shows, one at a time. */
type LegalReadingLocale = "en" | "th";

/**
 * The language a bilingual legal page shows (Terms of Service, the Privacy Notice).
 * The screen holds it above the desktop line (1024), where it swaps one layout for
 * another and remounts the article, so a fold, an unfold or a rotation keeps it.
 * Display only: the app's own language does not change.
 */
export type LegalReadingLocaleState = {
  readonly readingLocale: LegalReadingLocale;
  readonly setReadingLocale: (next: LegalReadingLocale) => void;
};

/** Opens on Thai when the app is in Thai, on English otherwise, as before. */
export function useLegalReadingLocale(): LegalReadingLocaleState {
  const { locale } = useLocale();
  const [readingLocale, setReadingLocale] = useState<LegalReadingLocale>(
    locale === "th" ? "th" : "en",
  );
  return { readingLocale, setReadingLocale };
}
