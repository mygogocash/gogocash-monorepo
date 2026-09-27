import { memo, useMemo } from "react";

import { ArtSvg } from "../serviceArt/ArtSvg";

import { resolveCategoryArt } from "./resolveCategoryArt";

type CategoryArtProps = {
  /** A CATEGORY_ICON_KEYS value (see resolveCategoryArtKey); unknown keys draw "default". */
  readonly iconKey: string;
  /** Size of the square art box, in dp. */
  readonly size: number;
  readonly testID?: string;
};

/*
 * Colourful flat-3D illustration for a category (directory cards, GoFood-style
 * category circles), drawn in the same language as the v2 service art.
 * Decorative only: the card or chip carries the category name, so the art is
 * hidden from assistive tech on every platform (see ArtSvg). Pair it with
 * getCategoryTone(colors, iconKey).plate for the pastel ground behind it.
 */
function CategoryArtImpl({ iconKey, size, testID }: CategoryArtProps) {
  const art = useMemo(() => resolveCategoryArt(iconKey), [iconKey]);

  return (
    <ArtSvg
      art={art}
      idPrefix="categoryArt"
      size={size}
      testID={testID ?? `category-art-${art.artId}`}
    />
  );
}

export const CategoryArt = memo(CategoryArtImpl);
