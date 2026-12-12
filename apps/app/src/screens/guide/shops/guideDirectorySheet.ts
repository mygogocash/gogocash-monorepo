import { NavigationContext } from "expo-router/react-navigation";
import { useContext, useEffect, useState } from "react";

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

/**
 * Opens with no sheet, as before. Leaving the screen closes the sheet. A tab stays
 * mounted behind the tab in front, and a page under a page opened over it, so without
 * this a sheet kept through a widen would be drawn again when the window narrows while
 * the member is away, and be open when they come back.
 */
export function useGuideDirectorySheet(): GuideDirectorySheetState {
  const navigation = useContext(NavigationContext);
  const [sheet, setSheet] = useState<GuideDirectorySheet>(null);
  useEffect(
    () => navigation?.addListener("blur", () => setSheet(null)),
    [navigation],
  );
  return { sheet, setSheet };
}
