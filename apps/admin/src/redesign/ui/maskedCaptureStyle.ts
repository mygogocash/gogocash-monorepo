/**
 * How the masked screenshot reads a box's computed style (#5710 E4): the
 * colours, corners, borders, shadows, font, layer and clipping the snapshot
 * (`maskedCaptureSnapshot.ts`) needs to draw a box the way the page does.
 * Plain functions of a `CSSStyleDeclaration` and a box, so each rule is tested
 * here, apart from the walk over the page.
 */

export type Rect = { x: number; y: number; w: number; h: number };
/** Top left, top right, bottom right, bottom left. */
export type Radii = [number, number, number, number];
export type BorderSide = {
  width: number;
  color: string;
  style: "solid" | "dashed" | "dotted";
};
export type Shadow = {
  x: number;
  y: number;
  blur: number;
  spread: number;
  color: string;
};

// Fallbacks for a canvas, used only when the page's own computed style leaves a
// colour empty; a colour the page sets always wins. They are never a style the
// admin shows.
// design-ok: canvas fallbacks, not UI styling.
export const FALLBACK_INK = "rgb(0, 0, 0)";
const FALLBACK_SHADOW = "rgba(0, 0, 0, 0.25)";

export function px(value: string | undefined): number {
  const parsed = parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

export function numberOr(value: string | undefined, fallback: number): number {
  const parsed = parseFloat(value ?? "");
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** 0 for a colour that paints nothing, else 1 or the alpha the colour carries. */
export function alphaOf(color: string | undefined): number {
  const value = (color ?? "").trim().toLowerCase();
  if (value === "" || value === "transparent") return 0;
  const legacy = /^rgba?\(([^)]*)\)$/.exec(value);
  if (legacy) {
    const parts = legacy[1].split(/[\s,/]+/).filter(Boolean);
    if (parts.length >= 4) {
      const last = parts[3];
      return last.endsWith("%") ? parseFloat(last) / 100 : numberOr(last, 1);
    }
    return 1;
  }
  const modern = /\/\s*([\d.]+)(%?)\s*\)$/.exec(value);
  if (modern) {
    const amount = parseFloat(modern[1]);
    return modern[2] ? amount / 100 : amount;
  }
  return 1;
}

/** The four corners as the page shows them, scaled down the way CSS does when they do not fit. */
export function radiiOf(cs: CSSStyleDeclaration, rect: Rect): Radii {
  const corner = (value: string | undefined) => {
    const first = (value ?? "").trim().split(/\s+/)[0] ?? "";
    return first.endsWith("%")
      ? (parseFloat(first) / 100) * Math.min(rect.w, rect.h) || 0
      : px(first);
  };
  const [tl, tr, br, bl] = [
    cs.borderTopLeftRadius,
    cs.borderTopRightRadius,
    cs.borderBottomRightRadius,
    cs.borderBottomLeftRadius,
  ].map(corner);
  const fit = (room: number, sum: number) => (sum > room ? room / sum : 1);
  const scale = Math.min(
    fit(rect.w, tl + tr),
    fit(rect.w, bl + br),
    fit(rect.h, tl + bl),
    fit(rect.h, tr + br),
  );
  return [tl * scale, tr * scale, br * scale, bl * scale];
}

function splitTopLevel(value: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < value.length; i += 1) {
    const char = value[i];
    if (char === "(") depth += 1;
    else if (char === ")") depth -= 1;
    else if (char === "," && depth === 0) {
      parts.push(value.slice(start, i));
      start = i + 1;
    }
  }
  parts.push(value.slice(start));
  return parts;
}

/** The outer shadows of a box (an inset one is inside it and is not drawn). */
export function shadowsOf(cs: CSSStyleDeclaration): Shadow[] {
  const value = cs.boxShadow;
  if (!value || value === "none") return [];
  const shadows: Shadow[] = [];
  for (const part of splitTopLevel(value)) {
    if (/\binset\b/.test(part)) continue;
    const lengths = [...part.matchAll(/(-?\d*\.?\d+)px/g)].map((m) =>
      parseFloat(m[1]),
    );
    if (lengths.length < 2) continue;
    const color = part
      .replace(/(-?\d*\.?\d+)px/g, "")
      .replace(/\binset\b/g, "")
      .trim();
    shadows.push({
      x: lengths[0],
      y: lengths[1],
      blur: lengths[2] ?? 0,
      spread: lengths[3] ?? 0,
      color: color || FALLBACK_SHADOW,
    });
  }
  return shadows.slice(0, 3);
}

export function borderSide(
  cs: CSSStyleDeclaration,
  side: "Top" | "Right" | "Bottom" | "Left",
): BorderSide {
  const read = (suffix: string) =>
    cs.getPropertyValue(`border-${side.toLowerCase()}-${suffix}`) ||
    (cs as unknown as Record<string, string>)[
      `border${side}${suffix[0].toUpperCase()}${suffix.slice(1)}`
    ] ||
    "";
  const style = read("style");
  const width = style === "none" || style === "hidden" ? 0 : px(read("width"));
  return {
    width,
    color: read("color") || FALLBACK_INK,
    style: style === "dashed" || style === "dotted" ? style : "solid",
  };
}

/** The font the canvas needs, from the longhands (a browser may leave the shorthand empty). */
export function fontOf(cs: CSSStyleDeclaration): string {
  const style =
    cs.fontStyle && cs.fontStyle !== "normal" ? `${cs.fontStyle} ` : "";
  const weight = cs.fontWeight || "normal";
  const size = cs.fontSize || "16px";
  const family = cs.fontFamily || "sans-serif";
  return `${style}${weight} ${size} ${family}`;
}

export function layerOf(
  cs: CSSStyleDeclaration,
  parentLaysOut: boolean,
): { positioned: boolean; z: number } {
  const position = cs.position || "static";
  const z = parseInt(cs.zIndex, 10);
  const hasZ = Number.isFinite(z) && (position !== "static" || parentLaysOut);
  const transformed = !!cs.transform && cs.transform !== "none";
  return {
    positioned:
      position !== "static" ||
      hasZ ||
      numberOr(cs.opacity, 1) < 1 ||
      transformed,
    z: hasZ ? z : 0,
  };
}

export function clipsContent(cs: CSSStyleDeclaration): boolean {
  return /\b(hidden|clip|auto|scroll)\b/.test(
    `${cs.overflowX ?? ""} ${cs.overflowY ?? ""} ${cs.overflow ?? ""}`,
  );
}
