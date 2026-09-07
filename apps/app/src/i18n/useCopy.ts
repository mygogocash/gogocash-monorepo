import { useCallback } from "react";
import { useIntl } from "react-intl";

import { isSupportedLocale } from "@mobile/i18n/locales";
import { translateCopy, type CopyValues } from "@mobile/i18n/messages";

// Thin hook around `translateCopy`: reads the active locale from the IntlProvider (mounted by
// LocaleProvider) and returns a `tc(englishString)` translator that reuses the web catalogs and
// falls back to the input English. All the logic lives in `translateCopy` (pure, source-tested).
//
// #2245 — the optional second argument fills `{placeholder}` tokens after the lookup. Write
// `tc("Send again in {seconds}s", { seconds })`, never `tc(`Send again in ${seconds}s`)`: the
// latter is a distinct catalog key per value, so it can never resolve.
export function useCopy(): (english: string, values?: CopyValues) => string {
  const { locale } = useIntl();
  const active = isSupportedLocale(locale) ? locale : "en";
  return useCallback(
    (english: string, values?: CopyValues): string =>
      translateCopy(english, active, values),
    [active],
  );
}
