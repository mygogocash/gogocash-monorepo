import type { ThaiPostcodeMatch } from "@mobile/data/thaiPostalLookup";

/**
 * Lazy entry point for the Thai postcode lookup.
 *
 * `thaiPostalLookup.ts` carries an 82 KB dataset. Importing it statically put
 * that JSON on the profile tab's load path for every member, although only
 * someone typing a Thai postcode ever reads it. Callers import this module
 * instead and load the dataset with `import()` on first use.
 *
 * One shared promise, so concurrent keystrokes trigger one load. A failed load
 * clears the promise, so the next keystroke retries instead of reusing the
 * rejection for the rest of the session.
 */
export type ThaiPostcodeLookup = (input: string) => ThaiPostcodeMatch | null;

let loadedLookup: ThaiPostcodeLookup | null = null;
let pendingLookup: Promise<ThaiPostcodeLookup> | null = null;

/** The lookup if it has already loaded, otherwise null. Never starts a load. */
export function getLoadedThaiPostcodeLookup(): ThaiPostcodeLookup | null {
  return loadedLookup;
}

export function loadThaiPostcodeLookup(): Promise<ThaiPostcodeLookup> {
  if (loadedLookup) {
    return Promise.resolve(loadedLookup);
  }
  pendingLookup ??= import("@mobile/data/thaiPostalLookup").then(
    (module) => {
      loadedLookup = module.lookupThaiPostcode;
      return module.lookupThaiPostcode;
    },
    (error: unknown) => {
      pendingLookup = null;
      throw error;
    },
  );
  return pendingLookup;
}
