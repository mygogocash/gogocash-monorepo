# appicons.store style review

Reviewed 2026-09-27 for the GoGoCash logo upgrade. Source:
<https://www.appicons.store>, a storefront selling one-off app icons delivered
as a Figma link plus PNG and SVG. The storefront HTML lists 73 icons.

Measured figures come from the store's own 300 px and 708 px PNGs: tile alpha
plus a background-distance mask, over the whole catalog. The family split is a
visual classification, so treat it as approximate.

## What is on sale

- **Titles:** "App Icon" ×25 and "Mascot App Icon" ×21. The rest are Character
  ×3, and Chameleon, Bird, Emoji and Fitness ×2 each. Owl, Bee, Dog, Robot,
  Spark, Star, Diamond, Camera, Cloud, Plane, Flight, Subway, Workout and M
  appear once each.
- **Prices:** mostly US$200–250, a few US$150, a few free.
- **Exclusive rights:** a separate US$500 add-on ("exclusive rights to the usage
  of the App Icon … This is an add on"). A bought icon is non-exclusive by
  default, so the same art can ship in someone else's app.

## Families (73 icons, visual classification)

| Family | Share | Examples | Fit for GoGoCash |
| --- | --- | --- | --- |
| Soft-3D / glossy characters: blobs with two eyes, sometimes a smile | ~34% | 00, 10, 39, 40, 48, 53, 67 | **Yes**: the core language |
| Glass, iridescent, holographic | ~14% | 01, 44, 51, 59, 63 | No: rainbow sheen fights brand green |
| Flat bold silhouette on a flat saturated tile | ~12% | 02 M, 11 dog, 50 runner, 66 S | Partly: proves a letterform can be the hero |
| Sticker: thick black outline, white fill, googly eyes | ~11% | 05, 13, 29, 37, 65 | No: black outline is off-brand |
| Skeuomorphic objects (camera, pen, envelope, train) | ~12% | 16, 57, 58, 68 | No |
| Game / reward 3D (coin and chest, keyhole, gem, pixel bolt) | ~12% | 55 coin chest, 61, 04, 20 | Partly: coin idea for direction B |

Numbers refer to the local contact sheets the review was made from. Rebuild
them with the reproduction steps at the end.

## Measured geometry

- **Tile.** Full-canvas rounded square. The curve runs about 22.3% of the side
  along each edge, which is the iOS mask radius (22.37%). Deliver square art and
  let the OS mask it.
- **Hero size.** 56 of 73 icons have a contained subject. Its width is a median
  70% of the tile (IQR 66–79%), its height a median 68.5%, and it sits centred
  at (0.50, 0.50).
- **Bleed.** 16 of 73 (22%) deliberately run a big face, character or pattern
  off the edges. That works only when it is obviously on purpose. A letter
  sliced by the edge, as the current GO icon does to its O, reads as a crop.

## The rules we adopt

1. **One hero, no words.** A two-letter mark is fine: M and S appear as bold
   silhouettes. Never set a wordmark or tagline in the icon.
2. **Size.** The hero is 66–79% of the tile width and centred optically. For a
   wide mark like GO, aim for the top of that range (the masters use 74%).
3. **Tile.** One saturated hue with a same-hue gradient, lighter at the top-left
   and deeper at the bottom-right. The other option is clean near-white
   (`#F4F5FA`-ish) or near-black. Texture, if any, stays low-contrast: dot grid,
   rays, stars.
4. **Light from the top-left.**
   - Keep the silhouette crisp.
   - Put a soft shade inside the bottom edge.
   - Add a thin extruded side, 1.5–2% of the tile.
   - Cast a soft contact shadow onto the tile, tinted with the tile hue, never
     grey.
5. **Hue-shifted gradients.** Highlights go lighter and warmer; shadows go deeper
   and cooler. A white hero picks up a tint of the tile colour at its base, as
   bounce light.
6. **Faces are minimal.** Two vertical pill eyes, or round eyes with a catchlight,
   and at most a small smile. Because the face does the work, the icon reads at
   any size.
7. **No outlines on 3D icons.** Outlines belong only to the sticker family, at
   4–5% of the tile.
8. **Silhouette first.** The icon must read at 29 px and in grayscale. Highlights
   and shading are a bonus, never the carrier.

## What this means for the GO mark

- **Keep** the italic heavy GO and white-on-green, the equity users recognise.
- **Add** soft-3D depth: face gradient, extruded side, inner bottom shade and a
  contact shadow. Add a luminous tile too: glow at the top-left, deeper
  bottom-right.
- **Fix** the crop. The O is cut flat in every repo raster, so use
  `assets/go-mark.svg`, which restores it.
- **Optional:** a face in the O's counter (direction C), which moves GoGoCash
  into the store's dominant mascot family. That is a brand decision (Gate 1).

## Legal and brand line

Every store icon is a commercial product. Its style (soft 3D, glossy, pill eyes)
is not ownable, but a specific character or composition is. So never:

- copy or trace one;
- recolour or modify one;
- feed one to an image generator as a base, img2img source or reference for
  final art.

Buying one is still non-exclusive without the US$500 add-on, which is a poor fit
for a brand mark.

## Reproduce the review

```bash
curl -sL -A "Mozilla/5.0" https://www.appicons.store -o appicons.html
# Product blocks carry "urlSlug", "title" and a squarespace-cdn PNG URL; append ?format=300w or 750w.
# Tile radius: first opaque pixel along the top row / side. Hero size: pixels
# farther than 60 (RGB distance) from six background samples taken inside the tile.
```
