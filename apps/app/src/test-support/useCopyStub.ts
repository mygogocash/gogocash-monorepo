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
