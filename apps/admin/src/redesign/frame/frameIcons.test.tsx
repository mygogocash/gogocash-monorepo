// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  DASHBOARD_ICON_PATHS,
  DashboardIcon,
  type DashboardIconName,
} from "../dashboard/dashboardIcons";
import { FRAME_ICON_PATHS, FrameIcon, type FrameIconName } from "./frameIcons";

afterEach(() => {
  cleanup();
});

/**
 * #5739 I1: every redesign icon is a real picture. Each name draws a path that
 * sits inside the 24px viewBox, in `currentColor`, hidden from screen readers,
 * with no SVG id that two copies on one page would repeat. The names are a
 * closed union, so an unknown name fails typecheck instead of drawing blank.
 */
const FRAME_NAMES = Object.keys(FRAME_ICON_PATHS) as FrameIconName[];
const DASHBOARD_NAMES = Object.keys(
  DASHBOARD_ICON_PATHS,
) as DashboardIconName[];

// An unknown name is a type error, never a blank icon at run time.
// @ts-expect-error "notAnIcon" is not a FrameIconName
const unknownFrameIcon = () => <FrameIcon name="notAnIcon" />;
// @ts-expect-error "notAnIcon" is not a DashboardIconName
const unknownDashboardIcon = () => <DashboardIcon name="notAnIcon" />;
void unknownFrameIcon;
void unknownDashboardIcon;

type Point = [number, number];

const TOKEN =
  /[MmLlHhVvCcSsQqTtAaZz]|[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

/** Points along an elliptical arc (SVG 1.1 F.6.5), the end point included. */
function arcPoints(
  from: Point,
  radii: Point,
  rotation: number,
  large: boolean,
  sweep: boolean,
  to: Point,
): Point[] {
  let [rx, ry] = radii.map(Math.abs);
  if (rx === 0 || ry === 0) return [to];
  const phi = (rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const dx = (from[0] - to[0]) / 2;
  const dy = (from[1] - to[1]) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const top = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const bottom = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const coef =
    Math.sqrt(Math.max(0, top / bottom)) * (large === sweep ? -1 : 1);
  const cx1 = (coef * rx * y1) / ry;
  const cy1 = (-coef * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2;
  const cy = sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) =>
    Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const start = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let delta = angle(
    (x1 - cx1) / rx,
    (y1 - cy1) / ry,
    (-x1 - cx1) / rx,
    (-y1 - cy1) / ry,
  );
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;
  return Array.from({ length: 24 }, (_, k) => {
    const t = start + (delta * (k + 1)) / 24;
    const [ex, ey] = [rx * Math.cos(t), ry * Math.sin(t)];
    return [cos * ex - sin * ey + cx, sin * ex + cos * ey + cy] as Point;
  });
}

/** Points along a Bézier curve of any order, the end point included. */
function curvePoints(controls: Point[]): Point[] {
  return Array.from({ length: 16 }, (_, k) => {
    const t = (k + 1) / 16;
    let level = controls;
    while (level.length > 1) {
      level = level.slice(1).map((p, i) => {
        const q = level[i];
        return [q[0] + (p[0] - q[0]) * t, q[1] + (p[1] - q[1]) * t] as Point;
      });
    }
    return level[0];
  });
}

/**
 * Every point a path draws through, and the length it draws: the start of each
 * subpath, line ends, and samples along curves and arcs. Throws on anything it
 * cannot read, so a malformed path fails rather than passes.
 */
function tracePath(d: string): { points: Point[]; length: number } {
  const tokens = d.match(TOKEN) ?? [];
  const points: Point[] = [];
  let length = 0;
  let at: Point = [0, 0];
  let start: Point = [0, 0];
  let lastControl: Point | null = null;
  let command = "";
  let previous = "";
  let i = 0;
  const isCommand = (t: string | undefined) => !!t && /^[a-z]$/i.test(t);
  const num = () => {
    const t = tokens[i++];
    if (t === undefined || isCommand(t)) throw new Error(`cannot read "${d}"`);
    return Number(t);
  };
  const pair = (relative: boolean): Point => {
    const [x, y] = [num(), num()];
    return relative ? [at[0] + x, at[1] + y] : [x, y];
  };
  const go = (next: Point[]) => {
    for (const p of next) {
      length += Math.hypot(p[0] - at[0], p[1] - at[1]);
      points.push(p);
      at = p;
    }
  };
  const reflected = (): Point =>
    lastControl ? [2 * at[0] - lastControl[0], 2 * at[1] - lastControl[1]] : at;

  while (i < tokens.length) {
    if (isCommand(tokens[i])) command = tokens[i++];
    else if (!command || /z/i.test(command))
      throw new Error(`cannot read "${d}"`);
    const relative = command === command.toLowerCase();
    const kind = command.toUpperCase();
    let control: Point | null = null;
    switch (kind) {
      case "M":
        at = pair(relative);
        start = at;
        points.push(at);
        command = relative ? "l" : "L";
        break;
      case "L":
        go([pair(relative)]);
        break;
      case "H": {
        const x = num();
        go([[relative ? at[0] + x : x, at[1]]]);
        break;
      }
      case "V": {
        const y = num();
        go([[at[0], relative ? at[1] + y : y]]);
        break;
      }
      case "C": {
        const [c1, c2, end] = [pair(relative), pair(relative), pair(relative)];
        go(curvePoints([at, c1, c2, end]));
        control = c2;
        break;
      }
      case "S": {
        const c1 = /[CS]/.test(previous) ? reflected() : at;
        const [c2, end] = [pair(relative), pair(relative)];
        go(curvePoints([at, c1, c2, end]));
        control = c2;
        break;
      }
      case "Q": {
        const [c, end] = [pair(relative), pair(relative)];
        go(curvePoints([at, c, end]));
        control = c;
        break;
      }
      case "T": {
        const c = /[QT]/.test(previous) ? reflected() : at;
        go(curvePoints([at, c, pair(relative)]));
        control = c;
        break;
      }
      case "A": {
        const radii: Point = [num(), num()];
        const rotation = num();
        const large = num() !== 0;
        const sweep = num() !== 0;
        go(arcPoints(at, radii, rotation, large, sweep, pair(relative)));
        break;
      }
      case "Z":
        go([start]);
        break;
      default:
        throw new Error(`cannot read "${d}"`);
    }
    lastControl = control;
    previous = kind;
  }
  return { points, length };
}

const EVERY_ICON = [
  ...FRAME_NAMES.map((name) => ({
    set: "FrameIcon",
    name,
    d: FRAME_ICON_PATHS[name],
    draw: (size?: number) => <FrameIcon name={name} size={size} />,
  })),
  ...DASHBOARD_NAMES.map((name) => ({
    set: "DashboardIcon",
    name,
    d: DASHBOARD_ICON_PATHS[name],
    draw: (size?: number) => <DashboardIcon name={name} size={size} />,
  })),
];

describe("the path reader these tests use", () => {
  it("given lines, a curve and an arc > then it reads their points and length", () => {
    const square = tracePath("M4 4h16v16H4z");
    expect(square.length).toBeCloseTo(64);
    expect(square.points).toContainEqual([20, 20]);
    const circle = tracePath("M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z");
    const xs = circle.points.map((p) => p[0]);
    expect(Math.min(...xs)).toBeCloseTo(3, 1);
    expect(Math.max(...xs)).toBeCloseTo(21, 1);
    expect(circle.length).toBeCloseTo(2 * Math.PI * 9, 0);
    expect(() => tracePath("M4 4 L")).toThrow();
    expect(() => tracePath("Z 4 4")).toThrow();
  });
});

describe("every redesign icon name (#5739 I1)", () => {
  it("given the two icon sets > then each has names and they draw distinct pictures within a set", () => {
    expect(FRAME_NAMES.length).toBeGreaterThan(50);
    expect(DASHBOARD_NAMES.length).toBeGreaterThan(5);
    for (const paths of [FRAME_ICON_PATHS, DASHBOARD_ICON_PATHS]) {
      const drawings = Object.values(paths);
      expect(new Set(drawings).size).toBe(drawings.length);
    }
  });

  it.each(
    EVERY_ICON.map((icon) => [`${icon.set} ${icon.name}`, icon] as const),
  )("given %s > then a non-empty shape inside the viewBox", (_label, icon) => {
    const { container } = render(icon.draw());
    const path = container.querySelector("svg > path");
    expect(path?.getAttribute("d")).toBe(icon.d);
    const { points, length } = tracePath(icon.d);
    expect(length, "draws nothing").toBeGreaterThan(0);
    for (const [x, y] of points) {
      // Phosphor's 256 grid; its shapes are filled, so nothing overhangs.
      expect(x, `${icon.name} x`).toBeGreaterThanOrEqual(0);
      expect(x, `${icon.name} x`).toBeLessThanOrEqual(256);
      expect(y, `${icon.name} y`).toBeGreaterThanOrEqual(0);
      expect(y, `${icon.name} y`).toBeLessThanOrEqual(256);
    }
  });

  it.each(
    EVERY_ICON.map((icon) => [`${icon.set} ${icon.name}`, icon] as const),
  )(
    "given %s > then Phosphor's 256 viewBox, filled in currentColor and hidden from screen readers",
    (_label, icon) => {
      for (const size of [16, 20, 24]) {
        const { container, unmount } = render(icon.draw(size));
        const svg = container.querySelector("svg");
        expect(svg?.getAttribute("viewBox")).toBe("0 0 256 256");
        expect(svg?.getAttribute("width")).toBe(String(size));
        expect(svg?.getAttribute("height")).toBe(String(size));
        expect(svg?.getAttribute("fill")).toBe("currentColor");
        expect(svg?.getAttribute("stroke")).toBeNull();
        expect(svg?.getAttribute("aria-hidden")).toBe("true");
        // One path and nothing that could carry its own colour or an id.
        expect(svg?.children).toHaveLength(1);
        const path = svg?.firstElementChild;
        expect(path?.tagName.toLowerCase()).toBe("path");
        expect(path?.getAttribute("fill")).toBeNull();
        expect(path?.getAttribute("stroke")).toBeNull();
        expect(path?.getAttribute("style")).toBeNull();
        unmount();
      }
    },
  );

  it("given every icon drawn twice on one page > then no SVG id exists to repeat", () => {
    const { container } = render(
      <>
        {EVERY_ICON.map((icon) => (
          <span key={`a-${icon.set}-${icon.name}`}>{icon.draw()}</span>
        ))}
        {EVERY_ICON.map((icon) => (
          <span key={`b-${icon.set}-${icon.name}`}>{icon.draw()}</span>
        ))}
      </>,
    );
    expect(container.querySelectorAll("svg")).toHaveLength(
      EVERY_ICON.length * 2,
    );
    expect(container.querySelectorAll("[id]")).toHaveLength(0);
    expect(
      container.querySelectorAll(
        "defs, use, clipPath, mask, linearGradient, symbol",
      ),
    ).toHaveLength(0);
  });
});

/**
 * The owner picked every admin icon from Phosphor, the set the customer app
 * uses (regular weight), one by one on 13 Nov 2026. Each name draws exactly
 * that Phosphor drawing, read here from the copy the app installs.
 */
const PHOSPHOR_DEFS = resolve(
  process.cwd(),
  "../../node_modules/phosphor-react-native/src/defs",
);
function phosphorRegular(glyph: string): string {
  const source = readFileSync(resolve(PHOSPHOR_DEFS, `${glyph}.tsx`), "utf8");
  const start = source.indexOf("'regular',");
  const block = source.slice(start, source.indexOf("</>", start));
  const paths = [...block.matchAll(/ d="([^"]+)"/g)].map((m) => m[1]);
  expect(paths, glyph).toHaveLength(1);
  return paths[0];
}

const OWNER_PICKS: Partial<Record<FrameIconName, string>> = {
  home: "House",
  wallet: "Wallet",
  users: "Users",
  store: "Medal",
  shop: "Storefront",
  megaphone: "Rocket",
  sliders: "SlidersHorizontal",
  settings: "Gear",
  chart: "PresentationChart",
  pulse: "Waveform",
  trackingLiveness: "Path",
  flag: "Flag",
  flashSale: "Lightning",
  swap: "ArrowsLeftRight",
  cashFlow: "CurrencyDollarSimple",
  clock: "ClockCountdown",
  tag: "Tag",
  referral: "UserPlus",
  refresh: "ArrowClockwise",
  receipt: "Receipt",
  search: "MagnifyingGlass",
  gift: "Gift",
  lock: "LockKey",
  plus: "Plus",
  more: "DotsThree",
  star: "Star",
  membership: "SealCheck",
  crown: "Crown",
  gogopass: "StarFour",
  signIn: "SignIn",
  inbox: "ChatsCircle",
  tray: "Tray",
  link: "LinkSimple",
  image: "Images",
  ticket: "Ticket",
  globe: "Globe",
  shield: "Shield",
  doc: "FileText",
  chevronRight: "CaretRight",
  chevronDown: "CaretDown",
  help: "QuestionMark",
  bell: "Bell",
  menu: "List",
  close: "X",
  calendar: "CalendarDots",
  crossCircle: "Prohibit",
  copy: "CopySimple",
  download: "DownloadSimple",
  check: "Check",
  arrowLeft: "CaretLeft",
  upload: "Paperclip",
  checkCircle: "Checks",
  trophy: "Trophy",
  cart: "ShoppingCartSimple",
  grid: "SquaresFour",
  chat: "ChatText",
  email: "EnvelopeSimple",
  coins: "Coins",
  warning: "Warning",
  user: "User",
  layers: "Stack",
  popups: "Slideshow",
  inventory: "StackSimple",
  box: "ShoppingBag",
  bellAlert: "Siren",
  searchMinus: "MagnifyingGlassMinus",
  eye: "Eye",
  eyeOff: "EyeSlash",
  sun: "Sun",
  moon: "MoonStars",
  apple: "AppleLogo",
  google: "GoogleLogo",
  facebook: "FacebookLogo",
  line: "ChatTeardropText",
  telegram: "TelegramLogo",
};
const OWNER_DASHBOARD_PICKS: Record<DashboardIconName, string> = {
  alert: "Warning",
  clock: "ClockCountdown",
  money: "Money",
  search: "MagnifyingGlassMinus",
  pause: "HandPalm",
  bank: "Bank",
  up: "ChartLineUp",
  down: "ChartLineDown",
  flat: "ArrowsHorizontal",
};

describe("the owner's icon picks of 13 Nov 2026", () => {
  it.each(Object.entries(OWNER_PICKS))(
    "given FrameIcon %s > then it draws Phosphor's %s",
    (name, glyph) => {
      expect(FRAME_ICON_PATHS[name as FrameIconName]).toBe(
        phosphorRegular(glyph),
      );
    },
  );

  it.each(Object.entries(OWNER_DASHBOARD_PICKS))(
    "given DashboardIcon %s > then it draws Phosphor's %s",
    (name, glyph) => {
      expect(DASHBOARD_ICON_PATHS[name as DashboardIconName]).toBe(
        phosphorRegular(glyph),
      );
    },
  );

  it("given the two pictures with a small sign > then only they are not a plain Phosphor drawing", () => {
    // Untagged orders: a shopping bag with a cross. Wallet frozen: a wallet
    // with a cross. Each is two Phosphor drawings joined into one shape.
    const plain = new Set(Object.keys(OWNER_PICKS));
    expect(FRAME_NAMES.filter((name) => !plain.has(name)).sort()).toEqual([
      "untagged",
      "walletOff",
    ]);
  });

  it("given the Missing conversions header and the dashboard's missing-claims tile > then they draw the same magnifier with a minus", () => {
    expect(FRAME_ICON_PATHS.searchMinus).toBe(DASHBOARD_ICON_PATHS.search);
  });
});

const CARD_DIR = resolve(
  process.cwd(),
  "../../docs/design/admin-redesign/guide/components/Icons",
);

describe("the Icons guide card (#5739 I1)", () => {
  const preview = () => readFileSync(resolve(CARD_DIR, "preview.html"), "utf8");
  const readme = () => readFileSync(resolve(CARD_DIR, "README.md"), "utf8");

  it("given the card > then it draws every icon from its exact path, once per set", () => {
    const html = preview();
    const symbols = [
      ...html.matchAll(/<symbol id="gi-(\w+)-(\w+)"[^>]*><path d="([^"]+)"/g),
    ];
    const drawn = new Map(symbols.map((m) => [`${m[1]}:${m[2]}`, m[3]]));
    const expected = new Map([
      ...FRAME_NAMES.map((n) => [`frame:${n}`, FRAME_ICON_PATHS[n]] as const),
      ...DASHBOARD_NAMES.map(
        (n) => [`dashboard:${n}`, DASHBOARD_ICON_PATHS[n]] as const,
      ),
    ]);
    expect(Object.fromEntries(drawn)).toEqual(Object.fromEntries(expected));
  });

  it("given each icon on the card > then it shows at 16, 20 and 24px in light and in dark, under its name", () => {
    const html = preview();
    for (const [set, names] of [
      ["frame", FRAME_NAMES],
      ["dashboard", DASHBOARD_NAMES],
    ] as const) {
      for (const name of names) {
        const figure = new RegExp(
          `<figure data-icon="${set}-${name}">([\\s\\S]*?)</figure>`,
        ).exec(html);
        expect(figure, `${set} ${name} figure`).not.toBeNull();
        const body = figure?.[1] ?? "";
        for (const theme of ["light", "dark"]) {
          const swatch = new RegExp(
            `<span class="swatch ${theme}">([\\s\\S]*?)</span>`,
          ).exec(body)?.[1];
          expect(swatch, `${set} ${name} ${theme}`).toBeTruthy();
          const sizes = [
            ...(swatch ?? "").matchAll(
              new RegExp(
                `<svg class="s(\\d+)"><use href="#gi-${set}-${name}"/></svg>`,
                "g",
              ),
            ),
          ].map((m) => m[1]);
          expect(sizes, `${set} ${name} ${theme}`).toEqual(["16", "20", "24"]);
        }
        expect(body).toContain(`<figcaption>${name}</figcaption>`);
      }
    }
  });

  it("given the card's dark swatches > then they use the dark tokens, not the page's", () => {
    const html = preview();
    // The dark swatch sets its own ink and surface, so the card shows both
    // themes whatever theme the guide is read in.
    expect(html).toMatch(/\.swatch\.dark\s*\{[^}]*background:\s*#1a1f1d/i);
    expect(html).toMatch(/\.swatch\.dark\s*\{[^}]*color:\s*#b4beb9/i);
    expect(html).toMatch(/\.swatch\.light\s*\{[^}]*background:\s*#ffffff/i);
    expect(html).toMatch(/\.swatch\.light\s*\{[^}]*color:\s*#56605c/i);
  });

  it("given the card's README > then it names the rules the audit pins", () => {
    const text = readme();
    expect(text).toMatch(/^# Icons/m);
    for (const rule of [
      "currentColor",
      "0 0 256 256",
      "aria-hidden",
      "3:1",
      "frameIcons.test.tsx",
      "iconSweep.guard.test.ts",
    ]) {
      expect(text).toContain(rule);
    }
  });
});
