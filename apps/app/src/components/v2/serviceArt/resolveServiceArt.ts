import {
  getServiceArtPalette,
  type ServiceArtPalette,
  type ServiceToneId,
} from "@mobile/theme/serviceColors";

import {
  isGradientPaint,
  resolveServiceArtId,
  serviceArtShapes,
  type ServiceArtId,
  type ServiceArtPaint,
  type ServiceArtShape,
} from "./serviceArtShapes";

export type ResolvedArtGradient = {
  /** Local key; ServiceArt prefixes it with a per-mount id. */
  readonly key: string;
  readonly from: string;
  readonly to: string;
};

export type ResolvedArtFill =
  | { readonly kind: "color"; readonly color: string }
  | { readonly kind: "gradient"; readonly key: string };

export type ResolvedArtPath = {
  readonly d: string;
  readonly fill: ResolvedArtFill;
  readonly opacity?: number;
  readonly evenOdd: boolean;
  readonly transform?: string;
};

/** Concrete gradients and paths, ready for ArtSvg. */
export type ResolvedArt = {
  readonly gradients: readonly ResolvedArtGradient[];
  readonly paths: readonly ResolvedArtPath[];
};

export type ResolvedServiceArt = ResolvedArt & {
  readonly artId: ServiceArtId;
};

type SolidPaintKey = keyof ServiceArtPalette;

function huePaint(paint: ServiceArtPaint): { hue: ServiceToneId; part: string } | null {
  const dot = paint.indexOf(".");
  if (dot < 0) return null;
  return { hue: paint.slice(0, dot) as ServiceToneId, part: paint.slice(dot + 1) };
}

/**
 * Resolve any shape list in the art language against one palette. Shared by
 * the service and category sets so both draw through the same rules: `body`
 * and `gold` are gradients, other paints are palette colours, and `hue.part`
 * paints (the More grid) borrow another service's family via `huePalette`.
 */
export function resolveArtShapes(
  shapes: readonly ServiceArtShape[],
  palette: ServiceArtPalette,
  huePalette: (hue: ServiceToneId) => ServiceArtPalette = () => palette,
): ResolvedArt {
  const gradients = new Map<string, ResolvedArtGradient>();

  const paths = shapes.map((shape): ResolvedArtPath => {
    const hue = huePaint(shape.paint);
    let fill: ResolvedArtFill;
    if (hue) {
      const borrowed = huePalette(hue.hue);
      if (hue.part === "body") {
        const key = `${hue.hue}-body`;
        gradients.set(key, { key, from: borrowed.light, to: borrowed.base });
        fill = { kind: "gradient", key };
      } else {
        fill = { kind: "color", color: borrowed.deep };
      }
    } else if (isGradientPaint(shape.paint)) {
      const key = shape.paint;
      const [from, to] =
        key === "gold" ? [palette.goldLight, palette.gold] : [palette.light, palette.base];
      gradients.set(key, { key, from, to });
      fill = { kind: "gradient", key };
    } else {
      fill = { kind: "color", color: palette[shape.paint as SolidPaintKey] };
    }
    return {
      d: shape.d,
      fill,
      evenOdd: shape.evenOdd ?? false,
      ...(shape.opacity === undefined ? {} : { opacity: shape.opacity }),
      ...(shape.transform ? { transform: shape.transform } : {}),
    };
  });

  return { gradients: [...gradients.values()], paths };
}

/**
 * Resolve a service's art to concrete colours. Pure and theme-free: Gojek
 * keeps its art identical in light and dark, so only the plate reads the theme
 * (see ServiceTile). Unknown ids draw the neutral More art; `disabled` draws
 * the same silhouette in the neutral palette, without the gold accent.
 */
export function resolveServiceArt(
  id: string,
  options: { readonly disabled?: boolean } = {},
): ResolvedServiceArt {
  const disabled = options.disabled ?? false;
  const artId = resolveServiceArtId(id);
  const art = resolveArtShapes(
    serviceArtShapes(artId, { disabled }),
    getServiceArtPalette(artId, { disabled }),
    (hue) => getServiceArtPalette(hue, { disabled }),
  );
  return { artId, ...art };
}
