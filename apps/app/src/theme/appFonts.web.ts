/*
 * Web registers no font files (#3929). Web text asks for "DM Sans" or Anuphan by
 * weight (uiFontFamily.ts), and the Google Fonts stylesheet in public/index.html
 * serves both families, Thai included. The per-weight names in appFonts.ts are
 * for iOS (iosFontFace.ts); on web they downloaded 11 TTFs no style draws with.
 *
 * Same export names as appFonts.ts, so AppProviders imports either one.
 */
export const gogoCashRuntimeFonts = {} as const;

/** The design mix's Light face comes from its own stylesheet on web (designMixFonts.ts). */
export const designMixOnlyFonts = {} as const;
