import { useState } from "react";

/** The sheet a directory guide has open over its page: the sort sheet, or none. */
export type GuideDirectorySheet = "sort" | null;

/**
 * The open sheet of a directory guide (All shops, Explore Brands, a category's page,
 * Discover). The screen holds it above where it swaps layouts at the desktop line
 * (1024): the guide draws only below the line, so a fold, an unfold or a rotation
 * across it unmounts the guide, and a sheet that was open is open again on return.
 */
export type GuideDirectorySheetState = {
  readonly sheet: GuideDirectorySheet;
  readonly setSheet: (next: GuideDirectorySheet) => void;
};

/** Opens with no sheet, as before. */
export function useGuideDirectorySheet(): GuideDirectorySheetState {
  const [sheet, setSheet] = useState<GuideDirectorySheet>(null);
  return { sheet, setSheet };
}
