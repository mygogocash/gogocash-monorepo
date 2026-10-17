import type { ServiceToneId } from "@mobile/theme/serviceColors";

/*
 * Illustrated service art — pure shape data, no React.
 *
 * Gojek's service tiles carry colourful, flat-3D art that sits on a pastel
 * plate and pops slightly past its top-right corner. This is GoGoCash's own
 * set, drawn on one 48-unit grid in one language:
 *
 * - a main object in the service's hue: a light→saturated body gradient, a
 *   2.5-unit darker "lip" under it for thickness, and one white shine;
 * - one small accent (coin, sparkle, bolt, badge…) in the shared gold, placed
 *   top-right so it is the part that breaks the plate edge;
 * - rounded geometry, no outlines.
 *
 * Shapes name a PAINT, never a colour: ServiceArt resolves paints against
 * getServiceArtPalette, so the palette stays tokenised and the disabled
 * treatment is just a different palette. Kept import-free at runtime (the only
 * import is a type) so a node script can render the exact same markup for the
 * visual review sheet under .superpowers/sdd/…/service-art/.
 */

export const SERVICE_ART_VIEWBOX = 48;

/** Services with bespoke art. Anything else draws the neutral More art. */
export type ServiceArtId = ServiceToneId;

type HuePaint = `${ServiceToneId}.body` | `${ServiceToneId}.deep`;

export type ServiceArtPaint =
  /** Gradient light → base of the service hue. */
  | "body"
  | "light"
  | "base"
  | "deep"
  | "pale"
  | "soft"
  /** Gradient goldLight → gold. */
  | "gold"
  | "goldLight"
  | "goldDeep"
  | "shine"
  /** Another service's body gradient or depth shade (the More grid only). */
  | HuePaint;

export type ServiceArtShape = {
  readonly d: string;
  readonly paint: ServiceArtPaint;
  readonly opacity?: number;
  readonly evenOdd?: boolean;
  /** SVG transform list, applied in the 48-unit viewBox. */
  readonly transform?: string;
  /**
   * The gold top-right flourish (coin, sparkle, bolt…). A disabled tile drops
   * it: the "Soon" badge sits exactly there, and a not-yet-live service
   * should not sparkle.
   */
  readonly accent?: boolean;
};

/** Gradient paints and their stop pairs (palette keys). */
export const SERVICE_ART_GRADIENT_LINE = {
  x1: "0.2",
  y1: "0",
  x2: "0.75",
  y2: "1",
} as const;

export function isGradientPaint(paint: ServiceArtPaint): boolean {
  return paint === "body" || paint === "gold" || paint.endsWith(".body");
}

// ---------------------------------------------------------------- geometry

const r2 = (value: number) => Math.round(value * 100) / 100;

export function circle(cx: number, cy: number, r: number): string {
  return `M${r2(cx - r)} ${r2(cy)}A${r} ${r} 0 1 0 ${r2(cx + r)} ${r2(cy)}A${r} ${r} 0 1 0 ${r2(cx - r)} ${r2(cy)}Z`;
}

export function rrect(x: number, y: number, w: number, h: number, radius: number): string {
  const r = Math.min(radius, w / 2, h / 2);
  return [
    `M${r2(x + r)} ${r2(y)}`,
    `H${r2(x + w - r)}`,
    `A${r} ${r} 0 0 1 ${r2(x + w)} ${r2(y + r)}`,
    `V${r2(y + h - r)}`,
    `A${r} ${r} 0 0 1 ${r2(x + w - r)} ${r2(y + h)}`,
    `H${r2(x + r)}`,
    `A${r} ${r} 0 0 1 ${r2(x)} ${r2(y + h - r)}`,
    `V${r2(y + r)}`,
    `A${r} ${r} 0 0 1 ${r2(x + r)} ${r2(y)}`,
    "Z",
  ].join("");
}

/** Four-point sparkle with softly pinched sides. */
export function sparkle(cx: number, cy: number, r: number): string {
  const k = r * 0.2;
  return [
    `M${r2(cx)} ${r2(cy - r)}`,
    `Q${r2(cx + k)} ${r2(cy - k)} ${r2(cx + r)} ${r2(cy)}`,
    `Q${r2(cx + k)} ${r2(cy + k)} ${r2(cx)} ${r2(cy + r)}`,
    `Q${r2(cx - k)} ${r2(cy + k)} ${r2(cx - r)} ${r2(cy)}`,
    `Q${r2(cx - k)} ${r2(cy - k)} ${r2(cx)} ${r2(cy - r)}`,
    "Z",
  ].join("");
}

/** Five-point star, point up, with lightly rounded tips. */
export function star(cx: number, cy: number, outer: number, inner: number): string {
  const points: string[] = [];
  for (let index = 0; index < 10; index += 1) {
    const radius = index % 2 === 0 ? outer : inner;
    const angle = (Math.PI / 5) * index - Math.PI / 2;
    points.push(`${r2(cx + radius * Math.cos(angle))} ${r2(cy + radius * Math.sin(angle))}`);
  }
  return `M${points.join("L")}Z`;
}

/** Annular sector; angles in degrees, 0 = east, clockwise (SVG y-down). */
export function sector(
  cx: number,
  cy: number,
  inner: number,
  outer: number,
  from: number,
  to: number,
): string {
  const point = (radius: number, degrees: number) => {
    const angle = (degrees * Math.PI) / 180;
    return `${r2(cx + radius * Math.cos(angle))} ${r2(cy + radius * Math.sin(angle))}`;
  };
  const large = Math.abs(to - from) > 180 ? 1 : 0;
  return [
    `M${point(outer, from)}`,
    `A${outer} ${outer} 0 ${large} 1 ${point(outer, to)}`,
    `L${point(inner, to)}`,
    `A${inner} ${inner} 0 ${large} 0 ${point(inner, from)}`,
    "Z",
  ].join("");
}

const LIP = 2.5;

export type LipOptions = { readonly depth?: number; readonly evenOdd?: boolean; readonly accent?: boolean };

/** The darker copy under a body that gives it thickness. */
export function lip(
  d: string,
  transform?: string,
  { depth = LIP, evenOdd, accent }: LipOptions = {},
): ServiceArtShape {
  return {
    d,
    paint: "deep",
    transform: transform ? `translate(0 ${depth}) ${transform}` : `translate(0 ${depth})`,
    ...(evenOdd ? { evenOdd } : {}),
    ...(accent ? { accent } : {}),
  };
}

export function goldLip(d: string, transform?: string, options: LipOptions = {}): ServiceArtShape {
  return { ...lip(d, transform, { depth: 1.8, ...options }), paint: "goldDeep" };
}

export const shine = (d: string, opacity = 0.55, transform?: string): ServiceArtShape => ({
  d,
  paint: "shine",
  opacity,
  ...(transform ? { transform } : {}),
});

export const asAccent = (shapes: readonly ServiceArtShape[]): readonly ServiceArtShape[] =>
  shapes.map((shape) => ({ ...shape, accent: true }));

// ------------------------------------------------------------------- art

/* Shop — a shopping bag with a gold coin popping out top-right. */
const bag = rrect(4, 18, 30, 26, 6);
const coin = circle(36.5, 12.5, 8.5);
const shop: readonly ServiceArtShape[] = [
  {
    d: "M11 21V16.5A8 8 0 0 1 27 16.5V21H23.2V16.5A4.2 4.2 0 0 0 14.8 16.5V21Z",
    paint: "deep",
  },
  lip(bag),
  { d: bag, paint: "body" },
  { d: rrect(4, 18, 30, 5, 2.5), paint: "light", opacity: 0.9 },
  { d: circle(12.9, 26.5, 1.7), paint: "deep" },
  { d: circle(25.1, 26.5, 1.7), paint: "deep" },
  shine(rrect(7.5, 29, 3, 11, 1.5), 0.5),
  ...asAccent([
    goldLip(coin),
    { d: coin, paint: "gold" },
    { d: circle(36.5, 12.5, 5.4), paint: "goldDeep", opacity: 0.35 },
    { d: circle(36.5, 12.5, 4.4), paint: "gold" },
    shine(rrect(31.6, 8.2, 2.2, 5.6, 1.1), 0.7, "rotate(30 32.7 11)"),
  ]),
];

/* Travel — a plane climbing to the top-right over a small cloud. */
const PLANE = "rotate(45 22 24)";
const fuselage = rrect(18.5, 4, 7, 36, 3.5);
const wings =
  "M22 17.5L5.2 28.6Q4 29.4 4.6 30.8L5 31.6Q5.4 32.4 6.3 32.1L22 26.6L37.7 32.1Q38.6 32.4 39 31.6L39.4 30.8Q40 29.4 38.8 28.6Z";
const tail =
  "M22 34L14.8 38.4Q14 39 14.4 39.8L14.6 40.3Q15 41 15.8 40.7L22 38.6L28.2 40.7Q29 41 29.4 40.3L29.6 39.8Q30 39 29.2 38.4Z";
const cloudPuffs = [circle(27.5, 39.6, 4.4), circle(33.4, 37, 5.8), rrect(22, 39.2, 19.5, 7, 3.5)];
const travel: readonly ServiceArtShape[] = [
  ...cloudPuffs.map((d) => ({ d, paint: "soft" as const, transform: "translate(0 1.8)" })),
  ...cloudPuffs.map((d) => ({ d, paint: "shine" as const })),
  { d: wings, paint: "deep", transform: `translate(0 1.8) ${PLANE}` },
  { d: wings, paint: "base", transform: PLANE },
  { d: tail, paint: "base", transform: PLANE },
  lip(fuselage, PLANE, { depth: 1.8 }),
  { d: fuselage, paint: "body", transform: PLANE },
  { d: rrect(19.8, 8, 4.4, 3.4, 1.7), paint: "shine", transform: PLANE },
  shine(rrect(19.6, 14, 1.8, 14, 0.9), 0.55, PLANE),
];

/* Promos (deals) — a coupon ticket with a %, a gold ticket tucked behind. */
const ticket =
  "M8 16H36A4 4 0 0 1 40 20V22.5A3.5 3.5 0 0 0 40 29.5V32A4 4 0 0 1 36 36H8A4 4 0 0 1 4 32V29.5A3.5 3.5 0 0 0 4 22.5V20A4 4 0 0 1 8 16Z";
const FRONT_TICKET = "rotate(-14 22 28) translate(-1 3)";
const BACK_TICKET = "translate(9 -10) rotate(16 22 26) scale(0.78) translate(6 7)";
const deals: readonly ServiceArtShape[] = [
  ...asAccent([goldLip(ticket, BACK_TICKET), { d: ticket, paint: "gold", transform: BACK_TICKET }]),
  lip(ticket, FRONT_TICKET),
  { d: ticket, paint: "body", transform: FRONT_TICKET },
  ...[19.4, 23.8, 28.2, 32.6].map((y) => ({
    d: rrect(14.2, y - 1.3, 1.6, 2.6, 0.8),
    paint: "pale" as const,
    opacity: 0.8,
    transform: FRONT_TICKET,
  })),
  { d: circle(23.6, 22.6, 2.4), paint: "shine", transform: FRONT_TICKET },
  { d: circle(31.4, 29.4, 2.4), paint: "shine", transform: FRONT_TICKET },
  {
    d: rrect(26.3, 18.8, 2.4, 14.4, 1.2),
    paint: "shine",
    transform: `${FRONT_TICKET} rotate(40 27.5 26)`,
  },
  shine(rrect(7, 19.5, 2.4, 6, 1.2), 0.45, FRONT_TICKET),
];

/* Quests — a trophy with a star, a gold sparkle over its shoulder. */
const cup = "M10 10H34V20A12 12 0 0 1 10 20Z";
const quest: readonly ServiceArtShape[] = [
  { d: `${circle(9, 18, 5.6)}${circle(9, 18, 2.9)}`, paint: "deep", evenOdd: true },
  { d: `${circle(35, 18, 5.6)}${circle(35, 18, 2.9)}`, paint: "deep", evenOdd: true },
  { d: rrect(19.5, 29, 5, 8, 1.2), paint: "deep" },
  lip(rrect(12.5, 35.5, 19, 8.5, 3)),
  { d: rrect(12.5, 35.5, 19, 8.5, 3), paint: "base" },
  { d: rrect(17, 38.3, 10, 3, 1.5), paint: "gold" },
  lip(cup),
  { d: cup, paint: "body" },
  { d: rrect(8.5, 8, 27, 5, 2.5), paint: "light" },
  { d: star(22, 20.5, 6, 2.8), paint: "gold" },
  shine(rrect(13, 14.5, 2.6, 9, 1.3), 0.5),
  ...asAccent([
    { d: sparkle(39.5, 6.5, 6), paint: "gold" },
    { d: sparkle(44.6, 15.4, 2.6), paint: "gold" },
  ]),
];

/* Favorites — a glossy heart with a gold sparkle. */
const heart =
  "M21 42.5C18.4 41 4 32.4 4 21.5C4 15.2 8.4 11 13.6 11C16.9 11 19.5 12.8 21 15.4C22.5 12.8 25.1 11 28.4 11C33.6 11 38 15.2 38 21.5C38 32.4 23.6 41 21 42.5Z";
const favorite: readonly ServiceArtShape[] = [
  lip(heart),
  { d: heart, paint: "body" },
  shine(rrect(8.6, 15.4, 4.2, 8.4, 2.1), 0.6, "rotate(-35 10.7 19.6)"),
  shine(circle(12.4, 26.2, 1.3), 0.5),
  ...asAccent([
    { d: sparkle(38.5, 9.5, 6.5), paint: "gold" },
    { d: sparkle(45, 18.5, 2.6), paint: "gold" },
    { d: circle(33.2, 3.4, 1.4), paint: "gold" },
  ]),
];

/* GoLink — two interlocked chain links and a gold spark. */
const LINK = "rotate(-45 22 27.5)";
const linkRing = (x: number) =>
  `${rrect(x, 20, 23, 15, 7.5)}${rrect(x + 6, 24.75, 11, 5.5, 2.75)}`;
const backLink = linkRing(2.5);
const frontLink = linkRing(19.5);
// The back link's top-right quarter, redrawn over the front link so the two
// read as interlocked rather than stacked.
const backLinkCrossing = "M16.75 20H18A7.5 7.5 0 0 1 25.5 27.5H19.5A2.75 2.75 0 0 0 16.75 24.75Z";
const bolt =
  "M40.5 0.8L33.2 11.7Q32.6 12.7 33.8 12.7H37.4L35.4 19.9Q35.2 20.9 36 20.2L44.1 9.2Q44.7 8.3 43.6 8.3H40L42 1.5Q42.2 0.3 40.5 0.8Z";
const golink: readonly ServiceArtShape[] = [
  lip(backLink, LINK, { evenOdd: true }),
  { d: backLink, paint: "light", evenOdd: true, transform: LINK },
  lip(frontLink, LINK, { evenOdd: true }),
  { d: frontLink, paint: "body", evenOdd: true, transform: LINK },
  { d: backLinkCrossing, paint: "light", transform: LINK },
  shine(rrect(24.5, 21.6, 10, 2, 1), 0.5, LINK),
  ...asAccent([goldLip(bolt), { d: bolt, paint: "gold" }]),
];

/* GoGoTrack — a gold magnifier scanning a location pin. */
const pin = "M16 44C14.6 42.6 5 32 5 21.5A11 11 0 0 1 27 21.5C27 32 17.4 42.6 16 44Z";
const lensRing = `${circle(31, 17, 10)}${circle(31, 17, 7)}`;
const handle = rrect(36.6, 24.5, 5.2, 13, 2.6);
const HANDLE = "rotate(-45 39.2 31)";
const gototrack: readonly ServiceArtShape[] = [
  lip(pin),
  { d: pin, paint: "body" },
  { d: circle(16, 21.5, 4.4), paint: "shine" },
  shine(rrect(8.4, 16, 2.6, 8, 1.3), 0.5),
  lip(handle, HANDLE, { depth: 1.6 }),
  { d: handle, paint: "base", transform: HANDLE },
  { d: circle(31, 17, 7), paint: "shine", opacity: 0.55 },
  goldLip(lensRing, undefined, { depth: 1.6, evenOdd: true }),
  { d: lensRing, paint: "gold", evenOdd: true },
  shine(rrect(26, 12.5, 2.2, 5, 1.1), 0.85, "rotate(40 27.1 15)"),
];

/* More — four rounded squares, one per launcher hue; the fourth pops. */
const moreSquare = (
  x: number,
  y: number,
  hue: ServiceToneId,
  transform?: string,
): readonly ServiceArtShape[] => {
  const d = rrect(x, y, 15, 15, 5);
  return [
    {
      d,
      paint: `${hue}.deep`,
      transform: transform ? `translate(0 2) ${transform}` : "translate(0 2)",
    },
    { d, paint: `${hue}.body`, ...(transform ? { transform } : {}) },
    shine(rrect(x + 3, y + 3, 2.4, 6, 1.2), 0.5, transform),
  ];
};
const more: readonly ServiceArtShape[] = [
  ...moreSquare(5, 12, "shop"),
  ...moreSquare(5, 29, "deals"),
  ...moreSquare(22, 29, "travel"),
  ...moreSquare(24, 9, "quest", "rotate(14 31.5 16.5)"),
];

/* GoGoPass (membership) — a gift box with a white bow and a gold crown. */
const boxBase = rrect(7, 27, 28, 17, 4);
const boxLid = rrect(5, 21, 32, 8, 3);
const bowLeft = "M21 21C17 13.5 9 12 8.6 16.8C8.3 20.4 14.5 21 21 21Z";
const bowRight = "M21 21C25 13.5 33 12 33.4 16.8C33.7 20.4 27.5 21 21 21Z";
const crown =
  "M32.5 12.5Q31.6 12.5 31.7 11.6L32 3.6Q32.1 2.6 32.9 3.2L35.6 6.6L38.2 1.9Q39 0.8 39.8 1.9L42.4 6.6L45.1 3.2Q45.9 2.6 46 3.6L46.3 11.6Q46.4 12.5 45.5 12.5Z";
const CROWN = "rotate(14 39 7) translate(0 1)";
const membership: readonly ServiceArtShape[] = [
  lip(boxBase),
  { d: boxBase, paint: "body" },
  lip(boxLid, undefined, { depth: 1.8 }),
  { d: boxLid, paint: "light" },
  { d: rrect(18.5, 21, 5, 23, 1.2), paint: "shine" },
  { d: rrect(18.5, 29, 5, 2.4, 0), paint: "soft" },
  { d: bowLeft, paint: "soft", transform: "translate(0 1.4)" },
  { d: bowRight, paint: "soft", transform: "translate(0 1.4)" },
  { d: bowLeft, paint: "shine" },
  { d: bowRight, paint: "shine" },
  { d: circle(21, 20.2, 2.7), paint: "soft" },
  shine(rrect(10, 32, 2.6, 8.5, 1.3), 0.45),
  ...asAccent([
    goldLip(crown, CROWN),
    { d: crown, paint: "gold", transform: CROWN },
    { d: rrect(31.8, 9.4, 14.4, 3.1, 1.5), paint: "goldDeep", opacity: 0.45, transform: CROWN },
    { d: circle(39, 6.6, 1.4), paint: "shine", opacity: 0.9, transform: CROWN },
  ]),
];

/* GoGoSpend — a wallet with a gold card sliding out. */
const card = rrect(11, 7, 25, 17, 3.2);
const CARD = "rotate(-12 23.5 15.5)";
const wallet = rrect(4, 18, 34, 26, 6.5);
const clasp = rrect(26, 26.5, 14, 11, 4.5);
const spend: readonly ServiceArtShape[] = [
  goldLip(card, CARD, { depth: 1.4 }),
  { d: card, paint: "gold", transform: CARD },
  { d: rrect(11, 11, 25, 3.4, 0), paint: "goldDeep", opacity: 0.7, transform: CARD },
  { d: rrect(14, 17, 5, 3.6, 1), paint: "shine", opacity: 0.8, transform: CARD },
  lip(wallet),
  { d: wallet, paint: "body" },
  { d: rrect(4, 18, 34, 6, 3), paint: "light", opacity: 0.85 },
  lip(clasp, undefined, { depth: 1.6 }),
  { d: clasp, paint: "base" },
  { d: circle(32, 32, 2.4), paint: "gold" },
  shine(rrect(7.5, 28, 2.6, 11, 1.3), 0.5),
];

/* My Rating Score (credit-score) — a score gauge with a gold star. */
const dial = circle(21, 29, 17);
const scoreStar = star(38.5, 9.5, 7.5, 3.6);
const creditScore: readonly ServiceArtShape[] = [
  lip(dial),
  { d: dial, paint: "body" },
  { d: circle(21, 29, 13), paint: "shine" },
  { d: sector(21, 29, 7.6, 11.2, 180, 238), paint: "gold" },
  { d: sector(21, 29, 7.6, 11.2, 241, 299), paint: "light" },
  { d: sector(21, 29, 7.6, 11.2, 302, 360), paint: "base" },
  { d: "M19.6 29.6L21 16.8L22.4 29.6Z", paint: "deep", transform: "rotate(38 21 29)" },
  { d: circle(21, 29, 3), paint: "deep" },
  { d: circle(21, 29, 1.2), paint: "shine" },
  shine(rrect(7.4, 21, 2.6, 8, 1.3), 0.45, "rotate(24 8.7 25)"),
  ...asAccent([goldLip(scoreStar), { d: scoreStar, paint: "gold" }]),
];

/* Invite Friends (referral) — two friendly busts and a gold plus badge. */
const bust = (x: number, y: number, width: number, bottom: number) => {
  const r = width / 2;
  return `M${x} ${bottom - 1.5}V${y + r}A${r} ${r} 0 0 1 ${x + width} ${y + r}V${bottom - 1.5}Q${x + width} ${bottom} ${x + width - 1.5} ${bottom}H${x + 1.5}Q${x} ${bottom} ${x} ${bottom - 1.5}Z`;
};
const backBust = bust(20, 25, 18, 40);
const frontBust = bust(3, 30, 25, 44);
const badge = circle(39, 11, 7);
const referral: readonly ServiceArtShape[] = [
  { d: backBust, paint: "light", transform: "translate(0 1.8)" },
  { d: backBust, paint: "soft" },
  { d: circle(29, 18, 5.6), paint: "soft" },
  lip(frontBust),
  { d: frontBust, paint: "body" },
  { d: circle(15.5, 21.5, 7.4), paint: "body" },
  shine(rrect(10.8, 17, 2.4, 5, 1.2), 0.55),
  shine(rrect(6.6, 36, 2.4, 5.5, 1.2), 0.45),
  ...asAccent([
    goldLip(badge),
    { d: badge, paint: "gold" },
    { d: rrect(37.6, 6.6, 2.8, 8.8, 1.4), paint: "shine" },
    { d: rrect(34.6, 9.6, 8.8, 2.8, 1.4), paint: "shine" },
  ]),
];

export const SERVICE_ART: Readonly<Record<ServiceArtId, readonly ServiceArtShape[]>> = {
  shop,
  travel,
  deals,
  quest,
  favorite,
  golink,
  more,
  membership,
  gototrack,
  spend,
  "credit-score": creditScore,
  referral,
};

export function resolveServiceArtId(id: string): ServiceArtId {
  return Object.prototype.hasOwnProperty.call(SERVICE_ART, id) ? (id as ServiceArtId) : "more";
}

/** The shapes a tile draws: a disabled tile keeps the silhouette, drops the accent. */
export function serviceArtShapes(
  id: string,
  options: { readonly disabled?: boolean } = {},
): readonly ServiceArtShape[] {
  const shapes = SERVICE_ART[resolveServiceArtId(id)];
  return options.disabled ? shapes.filter((shape) => !shape.accent) : shapes;
}

/**
 * Tile geometry (dp). The art box is the plate's size but hangs `overflow`
 * past its top-right corner, the way Gojek's art pops out of its tile; the
 * main object still centres on the plate because every drawing keeps its body
 * lower-left of the 48-unit grid and its accent top-right.
 */
export const SERVICE_ART_TILE = {
  plate: 56,
  radius: 18,
  art: 56,
  overflow: 5,
  /** A disabled ("Soon") tile draws neutral art, slightly faded. */
  disabledOpacity: 0.85,
} as const;
