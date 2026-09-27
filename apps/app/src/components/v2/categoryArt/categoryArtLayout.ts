/*
 * Where the category art sits inside a category directory card's image frame
 * (CategoryDirectoryCard). Pure numbers, so a node test and the visual review
 * sheet use the same geometry as the card.
 *
 * The frame keeps its size; the art is centred horizontally and sits slightly
 * low on the tinted plate, which keeps the drawing's body clear of the
 * "Category" badge in the frame's top-left corner.
 */
export const CATEGORY_CARD_ART = {
  /** Art box edge as a share of the frame's shorter side. */
  scale: 0.62,
  /** 0 = top, 0.5 = centred, 1 = bottom: where the spare height goes. */
  verticalBias: 0.68,
} as const;

export type CategoryCardArtLayout = {
  readonly size: number;
  readonly left: number;
  readonly top: number;
};

export function getCategoryCardArtLayout(
  frameWidth: number,
  aspectRatio: number,
): CategoryCardArtLayout {
  const width = Math.max(0, frameWidth);
  const height = aspectRatio > 0 ? width / aspectRatio : width;
  const size = Math.round(Math.min(width, height) * CATEGORY_CARD_ART.scale);
  return {
    size,
    left: Math.round((width - size) / 2),
    top: Math.round((height - size) * CATEGORY_CARD_ART.verticalBias),
  };
}
