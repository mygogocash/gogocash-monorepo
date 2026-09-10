// Render-harness stub for useCopy. The real hook calls useIntl(), which needs the IntlProvider that
// LocaleProvider mounts — screen render tests don't mount app providers, so the hook is stubbed to a
// passthrough (renders the English copy verbatim). The translation logic itself is covered by the
// source-suite test for `translateCopy`.
export function useCopy(): (
  english: string,
  values?: Readonly<Record<string, string | number>>,
) => string {
  return (english: string, values?: Readonly<Record<string, string | number>>) =>
    // #2245 — placeholders are filled even in the passthrough. Without this a
    // render test sees a literal "{name} invited you", which is neither what a
    // member sees nor a failure anyone would notice.
    values
      ? english.replace(/\{([a-zA-Z0-9_]+)\}/g, (token, key: string) => {
          const value = values[key];
          return value === undefined ? token : String(value);
        })
      : english;
}

/**
 * Same passthrough for a whole copy line.
 *
 * A `verbatim` line — one an operator wrote in the admin Referral programme
 * page — takes the same path here, because the real hook's only difference is
 * that it SKIPS the catalogue, and the catalogue is already stubbed out. Both
 * end at "fill the numbers, render the words".
 */
export function useCopyLine(): (line: {
  text: string;
  values?: Readonly<Record<string, string | number>>;
  verbatim?: true;
}) => string {
  const tc = useCopy();
  return (line) => tc(line.text, line.values);
}

/** The render harness mounts no IntlProvider, so English is the only locale. */
export function useActiveLocale(): "en" | "th" | "vi" {
  return "en";
}
