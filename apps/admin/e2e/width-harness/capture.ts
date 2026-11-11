/**
 * Masked screenshot check helpers (#5710 E4). Playwright-free, so the config
 * pin can unit-test how a picture is judged.
 *
 * The check runs in a real browser on a page with planted personal data. It
 * proves the picture hides it three ways, none of which is OCR: the canvas was
 * never asked to draw the planted words (`fillText` is hooked in the page);
 * the pixels where a marked element sits are one solid colour; and what the
 * browser sent is nothing, until Send is pressed.
 */

/** Hosts the check may open: this machine only. */
const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The admin the check opens: the mock admin it starts on `port`, or one that is
 * already running on this machine (`CAPTURE_HARNESS_URL`). Anything else is
 * refused. The check plants personal data, signs in with the mock password and
 * presses Add a screenshot, so it never opens a deployed admin or live data
 * (review of #6098, M2).
 */
export function captureHarnessBaseUrl(
  given: string | undefined,
  port: number,
): string {
  if (!given) return `http://localhost:${port}`;
  let host = "";
  try {
    host = new URL(given).hostname;
  } catch {
    // Not a URL: refused below, like any host that is not this machine.
  }
  if (!LOCAL_HOSTS.has(host)) {
    throw new Error(
      "CAPTURE_HARNESS_URL must be a mock admin on this machine (localhost or 127.0.0.1).",
    );
  }
  return given;
}

/** One phone in dark mode and one desktop in light: the two ends of the frame. */
export const CAPTURE_PROJECTS = ["1280-light", "390-dark"] as const;

/** What the spec plants. Words a pattern could not find: a name has no shape. */
export const PLANTED = {
  name: "Somchai Jaidee",
  phone: "081 234 5678",
  typed: "somchai.j@example.com",
  control: "Control text stays visible",
} as const;

/** The words a reader of the picture must never be able to read. */
export const PLANTED_NEEDLES = [
  "Somchai",
  "Jaidee",
  "081",
  "5678",
  "example",
] as const;

/**
 * How many different colours `rgba` (four bytes a pixel) holds. One means a
 * solid block; text on a plain ground holds the two colours and every shade
 * the edges of its letters blend through.
 */
export function distinctColours(rgba: ArrayLike<number>): number {
  const seen = new Set<number>();
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    seen.add(
      ((rgba[i] << 24) |
        (rgba[i + 1] << 16) |
        (rgba[i + 2] << 8) |
        rgba[i + 3]) >>>
        0,
    );
  }
  return seen.size;
}

/** Whether `rgba` has any pixel that is a pure `[r, g, b]` (the planted photo's colour). */
export function hasColour(
  rgba: ArrayLike<number>,
  colour: readonly [number, number, number],
): boolean {
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    if (
      rgba[i] === colour[0] &&
      rgba[i + 1] === colour[1] &&
      rgba[i + 2] === colour[2]
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Every string a canvas was asked to draw, joined: the words of the picture.
 * Letters are drawn one by one and spaces not at all, so a name comes out as
 * "SomchaiJaidee", which is why the needles are single words.
 */
export function drawnWords(drawn: readonly string[]): string {
  return drawn.join("");
}

/** The needles found in `text`, in any case: what leaked. */
export function leaked(text: string, needles: readonly string[]): string[] {
  const lower = text.toLowerCase();
  return needles.filter((needle) => lower.includes(needle.toLowerCase()));
}

/** A data URL's decoded size: the 2 MiB the API takes is judged on this. */
export function decodedBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  const body = dataUrl.slice(comma + 1);
  const padding = body.endsWith("==") ? 2 : body.endsWith("=") ? 1 : 0;
  return (body.length / 4) * 3 - padding;
}
