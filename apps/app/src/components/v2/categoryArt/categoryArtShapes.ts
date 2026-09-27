import type { CategoryIconKey } from "@gogocash/contracts";

import {
  asAccent,
  circle,
  goldLip,
  lip,
  rrect,
  sector,
  shine,
  sparkle,
  star,
  type ServiceArtShape,
} from "../serviceArt/serviceArtShapes";

/*
 * Illustrated category art — pure shape data, no React.
 *
 * One drawing per CATEGORY_ICON_KEY in the SAME language as the service art
 * (../serviceArt/serviceArtShapes.ts), on the same 48-unit grid:
 *
 * - a main object in the category's hue: light→saturated body gradient, a
 *   darker lip under it for thickness, one white shine;
 * - one small accent in the shared gold, top-right (sparkle, tag, tassel…);
 * - rounded geometry, no outlines.
 *
 * Shapes name a PAINT, never a colour; resolveCategoryArt resolves them
 * against getCategoryArtPalette (theme/categoryColors.ts), so the art stays
 * tokenised and identical in light and dark. The only runtime import is the
 * shared geometry, so a node script can render the exact markup for the
 * review sheet under .superpowers/sdd/…/category-art/.
 */

export type CategoryArtId = CategoryIconKey;

// ---------------------------------------------------------------- geometry

const r2 = (value: number) => Math.round(value * 100) / 100;

function ellipse(cx: number, cy: number, rx: number, ry: number): string {
  return `M${r2(cx - rx)} ${r2(cy)}A${rx} ${ry} 0 1 0 ${r2(cx + rx)} ${r2(cy)}A${rx} ${ry} 0 1 0 ${r2(cx - rx)} ${r2(cy)}Z`;
}

/** A round-capped thick polyline, as filled sub-paths (one paint, no stroke). */
function polyline(points: ReadonlyArray<readonly [number, number]>, width: number): string {
  const half = width / 2;
  const parts: string[] = points.map(([x, y]) => circle(x, y, half));
  for (let index = 1; index < points.length; index += 1) {
    const [x1, y1] = points[index - 1];
    const [x2, y2] = points[index];
    const length = Math.hypot(x2 - x1, y2 - y1) || 1;
    const nx = (-(y2 - y1) / length) * half;
    const ny = ((x2 - x1) / length) * half;
    parts.push(
      `M${r2(x1 + nx)} ${r2(y1 + ny)}L${r2(x2 + nx)} ${r2(y2 + ny)}L${r2(x2 - nx)} ${r2(y2 - ny)}L${r2(x1 - nx)} ${r2(y1 - ny)}Z`,
    );
  }
  return parts.join("");
}

/** A cog with `teeth` flat-topped teeth; pair with a centre circle (evenodd) for the hole. */
function gear(cx: number, cy: number, outer: number, inner: number, teeth: number): string {
  const step = (Math.PI * 2) / teeth;
  const half = step * 0.22;
  const points: string[] = [];
  for (let index = 0; index < teeth; index += 1) {
    const mid = index * step - Math.PI / 2;
    for (const [angle, radius] of [
      [mid - half * 1.6, inner],
      [mid - half, outer],
      [mid + half, outer],
      [mid + half * 1.6, inner],
    ] as const) {
      points.push(`${r2(cx + radius * Math.cos(angle))} ${r2(cy + radius * Math.sin(angle))}`);
    }
  }
  return `M${points.join("L")}Z`;
}

/** The gold two-point sparkle cluster most drawings carry top-right. */
const sparkles = (x = 39.5, y = 7.5, r = 5.8): readonly ServiceArtShape[] =>
  asAccent([
    { d: sparkle(x, y, r), paint: "gold" },
    { d: sparkle(x + 5.4, y + 8.4, r * 0.42), paint: "gold" },
  ]);

// ------------------------------------------------------------------- art

/* Shopping — a shopping bag with a gold bag tucked behind it (a haul). */
const frontBag = rrect(4, 20, 27, 24, 5.5);
const backBag = rrect(22, 11, 19, 21, 4);
const BACK_BAG = "rotate(12 31.5 21.5)";
const bagHandle = (cx: number, top: number, spread: number, weight: number) =>
  `M${r2(cx - spread)} ${top + spread + 4}V${top + spread}A${spread} ${spread} 0 0 1 ${r2(cx + spread)} ${top + spread}V${top + spread + 4}H${r2(cx + spread - weight)}V${top + spread}A${r2(spread - weight)} ${r2(spread - weight)} 0 0 0 ${r2(cx - spread + weight)} ${top + spread}V${top + spread + 4}Z`;
const shopping: readonly ServiceArtShape[] = [
  ...asAccent([
    { d: bagHandle(31.5, 5.5, 4.4, 1.8), paint: "goldDeep", transform: BACK_BAG },
    goldLip(backBag, BACK_BAG),
    { d: backBag, paint: "gold", transform: BACK_BAG },
    { d: rrect(22, 11, 19, 4, 2), paint: "goldLight", opacity: 0.9, transform: BACK_BAG },
  ]),
  { d: bagHandle(17.5, 11.5, 6.2, 2.4), paint: "deep" },
  lip(frontBag),
  { d: frontBag, paint: "body" },
  { d: rrect(4, 20, 27, 5, 2.5), paint: "light", opacity: 0.9 },
  { d: circle(11.3, 24.4, 1.5), paint: "deep" },
  { d: circle(23.7, 24.4, 1.5), paint: "deep" },
  { d: star(17.5, 34, 5.2, 2.4), paint: "shine", opacity: 0.92 },
  shine(rrect(7.4, 29, 2.6, 11, 1.3), 0.5),
];

/* Travel — a suitcase with straps and a gold plane taking off. */
const suitcase = rrect(7, 16, 28, 26, 6);
const planeBody = rrect(-1.7, -8.5, 3.4, 17, 1.7);
const planeWings =
  "M0 -2L-8.6 3.2Q-9.2 3.6 -8.9 4.3L-8.6 4.9Q-8.3 5.4 -7.7 5.2L0 2.4L7.7 5.2Q8.3 5.4 8.6 4.9L8.9 4.3Q9.2 3.6 8.6 3.2Z";
const planeTail =
  "M0 4.6L-3.6 6.9Q-4 7.3 -3.7 7.8L-3.5 8.1Q-3.2 8.4 -2.8 8.2L0 7.3L2.8 8.2Q3.2 8.4 3.5 8.1L3.7 7.8Q4 7.3 3.6 6.9Z";
const PLANE = "translate(38.5 10) rotate(45)";
const travel: readonly ServiceArtShape[] = [
  { d: `${rrect(14.5, 8, 13, 11, 4)}${rrect(17.5, 11, 7, 8, 1.8)}`, paint: "deep", evenOdd: true },
  { d: circle(13, 43.6, 2.6), paint: "deep" },
  { d: circle(29, 43.6, 2.6), paint: "deep" },
  lip(suitcase),
  { d: suitcase, paint: "body" },
  { d: rrect(13.4, 16, 3.4, 26, 0), paint: "pale", opacity: 0.75 },
  { d: rrect(25.2, 16, 3.4, 26, 0), paint: "pale", opacity: 0.75 },
  { d: rrect(18.5, 27.5, 5, 3.2, 1.2), paint: "deep", opacity: 0.55 },
  shine(rrect(9.6, 20, 2.4, 10, 1.2), 0.55),
  ...asAccent([
    goldLip(planeWings, PLANE, { depth: 1.2 }),
    goldLip(planeBody, PLANE, { depth: 1.2 }),
    { d: planeWings, paint: "gold", transform: PLANE },
    { d: planeTail, paint: "gold", transform: PLANE },
    { d: planeBody, paint: "gold", transform: PLANE },
    { d: rrect(-0.8, -6.2, 1.6, 3, 0.8), paint: "shine", opacity: 0.85, transform: PLANE },
  ]),
];

/* Food — a noodle bowl with an egg and gold chopsticks. */
const bowl = "M4 26H40Q40 34 34.2 39Q29.2 43.2 22 43.2Q14.8 43.2 9.8 39Q4 34 4 26Z";
const food: readonly ServiceArtShape[] = [
  ...asAccent([
    goldLip(rrect(31, 0.5, 2.8, 27, 1.4), "rotate(28 32.4 14)", { depth: 1.2 }),
    { d: rrect(31, 0.5, 2.8, 27, 1.4), paint: "gold", transform: "rotate(28 32.4 14)" },
    goldLip(rrect(36.2, 2.5, 2.8, 25, 1.4), "rotate(36 37.6 15)", { depth: 1.2 }),
    { d: rrect(36.2, 2.5, 2.8, 25, 1.4), paint: "gold", transform: "rotate(36 37.6 15)" },
  ]),
  { d: `${circle(12.5, 24, 6.5)}${circle(21.5, 20.5, 8.2)}${circle(30.5, 23.5, 6.8)}`, paint: "soft" },
  { d: rrect(12, 19.5, 7, 1.8, 0.9), paint: "shine", opacity: 0.7, transform: "rotate(-18 15.5 20.4)" },
  { d: rrect(16, 23.2, 8, 1.8, 0.9), paint: "shine", opacity: 0.7, transform: "rotate(-12 20 24.1)" },
  { d: circle(28.5, 19, 4.8), paint: "shine" },
  { d: circle(29, 19.3, 2.4), paint: "gold" },
  { d: rrect(15, 40.5, 14, 5, 2), paint: "deep" },
  lip(bowl),
  { d: bowl, paint: "body" },
  lip(rrect(3, 24, 38, 5, 2.5), undefined, { depth: 1.4 }),
  { d: rrect(3, 24, 38, 5, 2.5), paint: "light" },
  { d: rrect(9, 32, 26, 2.6, 1.3), paint: "pale", opacity: 0.55 },
  shine(rrect(8.6, 31, 2.6, 6.5, 1.3), 0.5, "rotate(-28 9.9 34.2)"),
];

/* Finance — a bank card and a stack of gold coins. */
const card = rrect(3, 11, 31, 21, 4);
const CARD = "rotate(-12 18.5 21.5)";
const coinBand = (y: number) => `M28 ${y}V${y + 2.6}A8 3.2 0 0 0 44 ${y + 2.6}V${y}Z`;
const coins: readonly ServiceArtShape[] = [37.5, 33.5, 29.5].flatMap((y) => [
  { d: coinBand(y), paint: "goldDeep" as const },
  { d: ellipse(36, y, 8, 3.2), paint: "gold" as const },
]);
const finance: readonly ServiceArtShape[] = [
  lip(card, CARD),
  { d: card, paint: "body", transform: CARD },
  { d: rrect(3, 16, 31, 4.2, 0), paint: "deep", opacity: 0.6, transform: CARD },
  { d: rrect(7, 23, 7, 5, 1.5), paint: "gold", transform: CARD },
  ...[18, 23, 28].map((x) => ({
    d: rrect(x, 25, 3.4, 1.8, 0.9),
    paint: "pale" as const,
    opacity: 0.8,
    transform: CARD,
  })),
  shine(rrect(6, 13, 9, 1.8, 0.9), 0.5, CARD),
  ...coins,
  { d: ellipse(36, 29.5, 4.6, 1.7), paint: "goldDeep", opacity: 0.35 },
  shine(rrect(30.4, 31.4, 2.2, 5.5, 1.1), 0.6),
  ...asAccent([
    { d: sparkle(40.5, 9, 4.6), paint: "gold" },
  ]),
];

/* Entertainment — a film clapperboard with a play button and a gold star. */
const board = rrect(4, 22, 32, 21, 4);
const clapper = rrect(4, 13.5, 32, 7, 2);
const CLAP = "rotate(-15 5 20.5)";
const clapStripes = [9, 16.5, 24, 31.5].map((x) => `M${x} 13.5H${x + 3.8}L${x + 0.8} 20.5H${x - 3}Z`).join("");
const barStripes = [7, 14.5, 22, 29.5].map((x) => `M${x} 22H${x + 3.8}L${x + 6.8} 27.5H${x + 3}Z`).join("");
const entertainment: readonly ServiceArtShape[] = [
  lip(clapper, CLAP, { depth: 1.6 }),
  { d: clapper, paint: "base", transform: CLAP },
  { d: clapStripes, paint: "shine", opacity: 0.9, transform: CLAP },
  lip(board),
  { d: board, paint: "body" },
  { d: rrect(4, 22, 32, 5.5, 2.5), paint: "deep" },
  { d: barStripes, paint: "shine", opacity: 0.9 },
  {
    d: "M17 31.2V39.8Q17 41.2 18.3 40.5L25.6 36.4Q26.8 35.7 25.6 35L18.3 30.5Q17 29.8 17 31.2Z",
    paint: "shine",
  },
  shine(rrect(7.2, 30.5, 2.4, 9, 1.2), 0.45),
  ...asAccent([
    goldLip(star(39.5, 9, 6.8, 3.2)),
    { d: star(39.5, 9, 6.8, 3.2), paint: "gold" },
    { d: circle(45.2, 18.4, 1.4), paint: "gold" },
  ]),
];

/* Electronics — a laptop with a phone leaning in front, and gold wi-fi arcs. */
const screen = rrect(4, 10, 30, 21, 3.5);
const laptopBase = "M1.5 31.5H36.5L35 36.2Q34.5 37.8 32.8 37.8H5.2Q3.5 37.8 3 36.2Z";
const phone = rrect(29, 18, 12.5, 24, 3.2);
const WIFI = "rotate(40 37.5 13.5)";
const electronics: readonly ServiceArtShape[] = [
  lip(screen, undefined, { depth: 1.8 }),
  { d: screen, paint: "body" },
  { d: rrect(7, 13, 24, 15, 1.8), paint: "deep" },
  { d: "M18 13H26L19.5 28H11.5Z", paint: "shine", opacity: 0.16 },
  { d: circle(19, 20.5, 3.4), paint: "light", opacity: 0.9 },
  lip(laptopBase, undefined, { depth: 1.6 }),
  { d: laptopBase, paint: "light" },
  { d: rrect(15, 31.5, 8, 1.8, 0.9), paint: "deep", opacity: 0.45 },
  lip(phone),
  { d: phone, paint: "body" },
  { d: rrect(31, 21.5, 8.5, 16.5, 1.4), paint: "soft" },
  { d: rrect(33.5, 19.4, 3.5, 1, 0.5), paint: "deep" },
  shine(rrect(32.4, 23.5, 1.8, 6.5, 0.9), 0.75),
  shine(rrect(6.4, 12.4, 2, 6, 1), 0.35),
  ...asAccent([
    { d: circle(37.5, 13.5, 1.9), paint: "gold", transform: WIFI },
    { d: sector(37.5, 13.5, 4.2, 6.6, 225, 315), paint: "gold", transform: WIFI },
    { d: sector(37.5, 13.5, 8.6, 11, 228, 312), paint: "gold", transform: WIFI },
  ]),
];

/* Fashion — a T-shirt on a gold hanger hook, and a gold sparkle. */
const shirt =
  "M14.5 9L6.5 13.2Q5.4 13.8 5 15L3 21.5Q2.7 22.6 3.8 23L9.5 25V41Q9.5 43.5 12 43.5H30Q32.5 43.5 32.5 41V25L38.2 23Q39.3 22.6 39 21.5L37 15Q36.6 13.8 35.5 13.2L27.5 9Q26 12.5 21 12.5Q16 12.5 14.5 9Z";
const hook = polyline(
  [
    [21, 11.5],
    [21, 7.4],
    [22.9, 5.7],
    [22.6, 3.2],
    [20.6, 2.3],
    [18.8, 3.4],
  ],
  2.1,
);
const fashion: readonly ServiceArtShape[] = [
  ...asAccent([{ d: hook, paint: "goldDeep", transform: "translate(0 0.9)" }, { d: hook, paint: "gold" }]),
  lip(shirt),
  { d: shirt, paint: "body" },
  {
    d: "M14.5 9Q16 12.5 21 12.5Q26 12.5 27.5 9L25.6 8.2Q24.4 10.6 21 10.6Q17.6 10.6 16.4 8.2Z",
    paint: "deep",
  },
  { d: rrect(9.5, 22, 1.6, 4, 0.8), paint: "deep", opacity: 0.35 },
  { d: rrect(30.9, 22, 1.6, 4, 0.8), paint: "deep", opacity: 0.35 },
  { d: rrect(23.5, 22.5, 6.5, 6.5, 1.8), paint: "light" },
  { d: rrect(23.5, 22.5, 6.5, 2, 1), paint: "deep", opacity: 0.3 },
  shine(rrect(12.6, 27, 2.6, 11, 1.3), 0.5),
  shine(rrect(6.6, 16, 2.2, 4.5, 1.1), 0.45, "rotate(18 7.7 18.2)"),
  ...asAccent([{ d: sparkle(39.5, 7, 5), paint: "gold" }]),
];

/* Beauty — a lipstick beside a round compact mirror, with gold sparkles. */
const compact = circle(13.5, 33, 10);
const lipstickCase = rrect(24.5, 27, 13, 17, 3);
const lipstickBullet = "M26.8 22V13Q26.8 10 29.4 8.6L35.2 5.5V22Z";
const beauty: readonly ServiceArtShape[] = [
  lip(compact),
  { d: compact, paint: "body" },
  { d: circle(13.5, 33, 7), paint: "soft" },
  { d: rrect(8.5, 28.6, 2.4, 6.5, 1.2), paint: "shine", opacity: 0.85, transform: "rotate(35 9.7 31.8)" },
  { d: circle(16.4, 36.6, 1.1), paint: "shine", opacity: 0.8 },
  { d: lipstickBullet, paint: "body" },
  { d: rrect(28.4, 12, 1.8, 7.5, 0.9), paint: "shine", opacity: 0.6 },
  goldLip(rrect(25.5, 21, 11, 6.5, 1.5), undefined, { depth: 1.2 }),
  { d: rrect(25.5, 21, 11, 6.5, 1.5), paint: "gold" },
  lip(lipstickCase),
  { d: lipstickCase, paint: "base" },
  { d: rrect(24.5, 27, 13, 3, 1.5), paint: "deep", opacity: 0.35 },
  shine(rrect(27, 31, 2.2, 9.5, 1.1), 0.45),
  ...sparkles(41.5, 8, 5),
];

/* Health — a heart with a pulse line and a gold-and-white capsule. */
const heart =
  "M20 42.5C17.5 41.1 4 32.9 4 22.5C4 16.5 8.2 12.5 13.2 12.5C16.3 12.5 18.6 14.2 20 16.7C21.4 14.2 23.7 12.5 26.8 12.5C31.8 12.5 36 16.5 36 22.5C36 32.9 22.5 41.1 20 42.5Z";
const pulse = polyline(
  [
    [7.5, 26],
    [13.5, 26],
    [16.3, 20.5],
    [20.5, 32],
    [24, 24],
    [26, 26.5],
    [32.5, 26.5],
  ],
  2.6,
);
const capsule = rrect(-3.6, -8.5, 7.2, 17, 3.6);
const CAPSULE = "translate(38.5 10) rotate(45)";
const health: readonly ServiceArtShape[] = [
  lip(heart),
  { d: heart, paint: "body" },
  { d: pulse, paint: "shine" },
  shine(rrect(8.2, 16.5, 3.4, 6.5, 1.7), 0.55, "rotate(-35 9.9 19.7)"),
  ...asAccent([
    goldLip(capsule, CAPSULE, { depth: 1.4 }),
    { d: capsule, paint: "shine", transform: CAPSULE },
    { d: "M-3.6 0V-4.9A3.6 3.6 0 0 1 3.6 -4.9V0Z", paint: "gold", transform: CAPSULE },
    { d: rrect(-2.2, -6.2, 1.4, 4, 0.7), paint: "shine", opacity: 0.7, transform: CAPSULE },
  ]),
];

/* Home — a house with an amber roof, a door and a gold key. */
const walls = rrect(9, 20, 26, 23.5, 3);
const roof =
  "M22 5.5Q23.2 5.5 24.2 6.3L40.2 19.4Q41.6 20.6 40.9 22Q40.4 23 39.2 23H4.8Q3.6 23 3.1 22Q2.4 20.6 3.8 19.4L19.8 6.3Q20.8 5.5 22 5.5Z";
const key = `${circle(0, 0, 4)}${circle(0, 0, 1.6)}${rrect(3, -1.1, 10, 2.2, 1.1)}${rrect(9, -1.1, 1.8, 4.4, 0.6)}${rrect(11.4, -1.1, 1.6, 3.4, 0.6)}`;
const KEY = "translate(35.5 4.5) rotate(38)";
const home: readonly ServiceArtShape[] = [
  { d: rrect(28.5, 8.5, 5.5, 10, 1.5), paint: "deep" },
  lip(walls),
  { d: walls, paint: "soft" },
  lip(roof, undefined, { depth: 2 }),
  { d: roof, paint: "body" },
  { d: rrect(18, 29.5, 8, 14, 2.4), paint: "base" },
  { d: circle(23.8, 37, 0.9), paint: "gold" },
  { d: rrect(12, 27, 4.5, 4.5, 1.2), paint: "light" },
  { d: rrect(28, 27, 4.5, 4.5, 1.2), paint: "light" },
  { d: rrect(12.8, 27.8, 1.3, 2.4, 0.65), paint: "shine", opacity: 0.8 },
  { d: rrect(28.8, 27.8, 1.3, 2.4, 0.65), paint: "shine", opacity: 0.8 },
  shine(rrect(11, 15.6, 9, 2, 1), 0.5, "rotate(-39 15.5 16.6)"),
  ...asAccent([
    goldLip(key, KEY, { depth: 1.2, evenOdd: true }),
    { d: key, paint: "gold", evenOdd: true, transform: KEY },
    { d: circle(0, 0, 2.6), paint: "goldDeep", opacity: 0.3, transform: KEY },
  ]),
];

/* Education — a graduation cap on a book, with a gold tassel. */
const capBoard = "M22 9.5L40.6 17.1Q42 17.7 40.6 18.3L22 26L3.4 18.3Q2 17.7 3.4 17.1Z";
const book = rrect(7, 33, 30, 10, 3);
const education: readonly ServiceArtShape[] = [
  lip(book, undefined, { depth: 2 }),
  { d: book, paint: "base" },
  { d: rrect(10, 35.2, 27, 3.4, 1.3), paint: "shine" },
  { d: rrect(10, 36.4, 27, 0.9, 0.45), paint: "pale" },
  { d: "M12 20V28.5Q12 32.5 22 32.5Q32 32.5 32 28.5V20L22 24.3Z", paint: "deep" },
  lip(capBoard, undefined, { depth: 2 }),
  { d: capBoard, paint: "body" },
  shine(rrect(9, 16.8, 9, 1.8, 0.9), 0.5, "rotate(-22 13.5 17.7)"),
  { d: circle(22, 17.7, 1.8), paint: "deep" },
  ...asAccent([
    { d: rrect(22, 16.9, 16, 1.6, 0.8), paint: "gold" },
    { d: rrect(36.6, 17.2, 1.6, 10, 0.8), paint: "gold" },
    goldLip("M35 26.5H39.8L40.6 31.6Q40.7 32.6 39.7 32.6H35.1Q34.1 32.6 34.2 31.6Z", undefined, {
      depth: 1.2,
    }),
    { d: "M35 26.5H39.8L40.6 31.6Q40.7 32.6 39.7 32.6H35.1Q34.1 32.6 34.2 31.6Z", paint: "gold" },
    { d: sparkle(41, 6.5, 5), paint: "gold" },
  ]),
];

/* Gift — a red present with a gold ribbon and bow, and gold sparkles. */
const giftBase = rrect(7, 25, 28, 19, 4);
const giftLid = rrect(5, 19, 32, 8, 3);
const bowLeft = "M21 19C17.5 11.5 10.5 10.2 10.1 14.8C9.8 18.4 15 19 21 19Z";
const bowRight = "M21 19C24.5 11.5 31.5 10.2 31.9 14.8C32.2 18.4 27 19 21 19Z";
const gift: readonly ServiceArtShape[] = [
  lip(giftBase),
  { d: giftBase, paint: "body" },
  lip(giftLid, undefined, { depth: 1.8 }),
  { d: giftLid, paint: "light" },
  { d: rrect(18.5, 19, 5, 25, 0), paint: "gold" },
  { d: rrect(18.5, 27, 5, 2, 0), paint: "goldDeep", opacity: 0.5 },
  goldLip(bowLeft, undefined, { depth: 1.2 }),
  goldLip(bowRight, undefined, { depth: 1.2 }),
  { d: bowLeft, paint: "gold" },
  { d: bowRight, paint: "gold" },
  { d: circle(21, 18.4, 2.6), paint: "goldDeep" },
  shine(rrect(10, 30, 2.6, 9, 1.3), 0.45),
  shine(rrect(13, 13.2, 3.2, 1.6, 0.8), 0.6, "rotate(-30 14.6 14)"),
  ...sparkles(40, 8, 5.6),
];

/* Sports — a tennis ball with its seams, and a gold star. */
const ball = circle(20.5, 27.5, 16);
const BALL = "rotate(-28 20.5 27.5)";
const sports: readonly ServiceArtShape[] = [
  lip(ball),
  { d: ball, paint: "body" },
  {
    d: "M8.6 16.6Q15.6 27.5 8.6 38.4L6.6 36.6Q12.4 27.5 6.6 18.4Z",
    paint: "shine",
    transform: BALL,
  },
  {
    d: "M32.4 16.6Q25.4 27.5 32.4 38.4L34.4 36.6Q28.6 27.5 34.4 18.4Z",
    paint: "shine",
    transform: BALL,
  },
  shine(rrect(10, 17.5, 2.6, 6.5, 1.3), 0.5, "rotate(38 11.3 20.8)"),
  ...asAccent([
    goldLip(star(39.5, 9, 6.8, 3.2)),
    { d: star(39.5, 9, 6.8, 3.2), paint: "gold" },
    { d: sparkle(45.2, 18.6, 2.3), paint: "gold" },
  ]),
];

/* Pets — a paw print and a gold bone. */
const pad =
  "M21 44C14.4 44 10.2 40.6 10.2 36.4C10.2 31 16 25.2 21 25.2C26 25.2 31.8 31 31.8 36.4C31.8 40.6 27.6 44 21 44Z";
const toes = [
  ellipse(10, 24.5, 3.7, 4.7),
  ellipse(16.6, 17.3, 3.9, 5),
  ellipse(25.4, 17.3, 3.9, 5),
  ellipse(32, 24.5, 3.7, 4.7),
];
const TOE_TILT = ["rotate(-24 10 24.5)", "rotate(-6 16.6 17.3)", "rotate(6 25.4 17.3)", "rotate(24 32 24.5)"];
const bone = `${rrect(-6, -1.7, 12, 3.4, 1.7)}${circle(-6, -2.2, 2.5)}${circle(-6, 2.2, 2.5)}${circle(6, -2.2, 2.5)}${circle(6, 2.2, 2.5)}`;
const BONE = "translate(39 8.5) rotate(-35)";
const pets: readonly ServiceArtShape[] = [
  ...toes.map((d, index) => lip(d, TOE_TILT[index], { depth: 1.8 })),
  ...toes.map((d, index) => ({ d, paint: "body" as const, transform: TOE_TILT[index] })),
  lip(pad),
  { d: pad, paint: "body" },
  shine(rrect(14, 30.5, 2.6, 5.5, 1.3), 0.5, "rotate(35 15.3 33.2)"),
  ...toes.map((_toe, index) =>
    shine(
      rrect([8.4, 15, 23.8, 30.4][index], [21.5, 14, 14, 21.5][index], 1.6, 3.4, 0.8),
      0.55,
      TOE_TILT[index],
    ),
  ),
  ...asAccent([
    goldLip(bone, BONE, { depth: 1.4 }),
    { d: bone, paint: "gold", transform: BONE },
    { d: rrect(-4.5, -0.9, 7, 1.2, 0.6), paint: "shine", opacity: 0.6, transform: BONE },
  ]),
];

/* Baby — a baby bottle with a milk line, and gold sparkles. */
const bottle = rrect(12, 19, 18, 25, 6);
const baby: readonly ServiceArtShape[] = [
  {
    d: "M16.2 15Q16.2 8.6 19.5 6.2Q21 5.1 22.5 6.2Q25.8 8.6 25.8 15Z",
    paint: "light",
  },
  { d: rrect(19.4, 7.5, 1.6, 4, 0.8), paint: "shine", opacity: 0.6 },
  lip(bottle),
  { d: bottle, paint: "body" },
  { d: rrect(14.2, 21.4, 13.6, 20.4, 4.2), paint: "shine" },
  { d: "M14.2 30.5H27.8V37.6Q27.8 41.8 23.6 41.8H18.4Q14.2 41.8 14.2 37.6Z", paint: "soft" },
  ...[24.5, 27.5, 33.5].map((y, index) => ({
    d: rrect(16, y, index === 1 ? 3 : 4.5, 1.4, 0.7),
    paint: "light" as const,
  })),
  lip(rrect(10.5, 14, 21, 6.5, 2.6), undefined, { depth: 1.8 }),
  { d: rrect(10.5, 14, 21, 6.5, 2.6), paint: "base" },
  shine(rrect(12.6, 15.6, 5, 1.6, 0.8), 0.45),
  ...asAccent([
    goldLip(star(38.5, 10, 6.4, 3)),
    { d: star(38.5, 10, 6.4, 3), paint: "gold" },
    { d: sparkle(44.6, 19.5, 2.4), paint: "gold" },
    { d: circle(32.8, 3.2, 1.3), paint: "gold" },
  ]),
];

/* Auto — a car in profile with gold headlights and a gold sparkle. */
const carBody =
  "M5 27.5Q5 24.6 7.8 23.9L14 22.5H34.5L39.8 24.2Q42.5 25 42.5 28V33Q42.5 35 40.5 35H7Q5 35 5 33Z";
const cabin = "M13.2 23.5L17 15.9Q17.8 14.5 19.4 14.5H29.4Q30.9 14.5 31.8 15.6L36.8 23.5Z";
const auto: readonly ServiceArtShape[] = [
  lip(cabin, undefined, { depth: 1.4 }),
  { d: cabin, paint: "light" },
  { d: "M17.8 22.5L20.1 17.6Q20.5 16.8 21.4 16.8H24.3V22.5Z", paint: "shine", opacity: 0.9 },
  { d: "M26.3 16.8H28.9Q29.7 16.8 30.2 17.4L33.6 22.5H26.3Z", paint: "shine", opacity: 0.9 },
  lip(carBody),
  { d: carBody, paint: "body" },
  { d: rrect(24.8, 23.5, 1.2, 9.5, 0.6), paint: "deep", opacity: 0.35 },
  { d: rrect(28, 27, 3.4, 1.4, 0.7), paint: "deep", opacity: 0.4 },
  { d: rrect(39.6, 26.6, 3, 2.8, 1.4), paint: "gold" },
  { d: rrect(5, 28, 2.4, 2.4, 1.2), paint: "deep", opacity: 0.45 },
  shine(rrect(8.5, 26, 11, 1.8, 0.9), 0.5),
  { d: circle(13.5, 35, 5.2), paint: "deep" },
  { d: circle(13.5, 35, 2.3), paint: "soft" },
  { d: circle(34, 35, 5.2), paint: "deep" },
  { d: circle(34, 35, 2.3), paint: "soft" },
  ...sparkles(40.5, 7.5, 5.4),
];

/* Services (Digital Services) — a cloud with a gold gear turning on it. */
const cloud =
  "M12 42.5H34.5A7.2 7.2 0 0 0 36.2 28.3A11 11 0 0 0 15.4 25.2A8.7 8.7 0 0 0 12 42.5Z";
const cogOuter = 8.4;
const services: readonly ServiceArtShape[] = [
  lip(cloud),
  { d: cloud, paint: "body" },
  { d: rrect(9, 37.2, 25, 2.4, 1.2), paint: "pale", opacity: 0.5 },
  shine(rrect(9.4, 30.4, 2.6, 6.4, 1.3), 0.55, "rotate(-20 10.7 33.6)"),
  shine(rrect(19, 20.6, 7, 2.2, 1.1), 0.5, "rotate(-24 22.5 21.7)"),
  ...asAccent([
    goldLip(gear(36.5, 12.5, cogOuter, 6.6, 8), undefined, { depth: 1.6 }),
    { d: `${gear(36.5, 12.5, cogOuter, 6.6, 8)}${circle(36.5, 12.5, 2.7)}`, paint: "gold", evenOdd: true },
    { d: `${circle(36.5, 12.5, 5)}${circle(36.5, 12.5, 2.7)}`, paint: "goldDeep", opacity: 0.35, evenOdd: true },
    shine(rrect(31.6, 8.4, 1.8, 4.4, 0.9), 0.75, "rotate(35 32.5 10.6)"),
  ]),
];

/* Default (Others) — a neutral tag with a gold sparkle. */
const tag =
  `M22 5Q23.3 5 24.3 5.9L32.8 13.8Q34 14.9 34 16.4V38Q34 42 30 42H14Q10 42 10 38V16.4Q10 14.9 11.2 13.8L19.7 5.9Q20.7 5 22 5Z${circle(22, 14.5, 3)}`;
const TAG_TILT = "rotate(-30 22 24)";
const defaultArt: readonly ServiceArtShape[] = [
  lip(tag, TAG_TILT, { evenOdd: true }),
  { d: tag, paint: "body", evenOdd: true, transform: TAG_TILT },
  { d: rrect(15, 25, 14, 2.8, 1.4), paint: "pale", opacity: 0.9, transform: TAG_TILT },
  { d: rrect(15, 30.8, 9, 2.8, 1.4), paint: "pale", opacity: 0.9, transform: TAG_TILT },
  shine(rrect(12.6, 20, 2.4, 14, 1.2), 0.45, TAG_TILT),
  ...sparkles(39.5, 8, 5.8),
];

export const CATEGORY_ART: Readonly<Record<CategoryArtId, readonly ServiceArtShape[]>> = {
  shopping,
  travel,
  food,
  finance,
  entertainment,
  electronics,
  fashion,
  beauty,
  health,
  home,
  education,
  gift,
  sports,
  pets,
  baby,
  auto,
  services,
  default: defaultArt,
};

export function resolveCategoryArtId(key: string): CategoryArtId {
  return Object.prototype.hasOwnProperty.call(CATEGORY_ART, key) ? (key as CategoryArtId) : "default";
}

export function categoryArtShapes(key: string): readonly ServiceArtShape[] {
  return CATEGORY_ART[resolveCategoryArtId(key)];
}
