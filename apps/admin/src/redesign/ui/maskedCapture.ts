import {
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_PIXELS,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_SIDE,
  checkProblemReportScreenshot,
} from "@gogocash/contracts";

import { CaptureError } from "./maskedCaptureError";
import {
  blobToDataUrl,
  browserPaintTools,
  canvasToPng,
  paintSnapshot,
  type PaintCanvas,
} from "./maskedCapturePaint";
import { snapshotPage, type PageSnapshot } from "./maskedCaptureSnapshot";

export { CaptureError } from "./maskedCaptureError";

/**
 * "Add a screenshot" in Report this problem (#5710 E4): a picture of the
 * visible page, in the browser, with every element the page marks as personal
 * data covered. No library, no screen-share prompt (`getDisplayMedia`), and
 * nothing leaves the browser: the result is a `data:image/png;base64,` string
 * in memory until the admin presses Send to Super Admin.
 *
 * Three steps, each in its own file. The page is read once, at the moment of
 * the call, into a list of things to draw (`maskedCaptureSnapshot.ts`:
 * personal data never enters the list); the list is drawn on a canvas
 * (`maskedCapturePaint.ts`); the canvas becomes a PNG. The drawing is tried at the display's pixel ratio first and
 * then smaller, until the PNG is at most 2 MiB, the size the API takes.
 * Whatever goes wrong comes out as a `CaptureError`, in plain words, and the
 * report can still go without a screenshot.
 */

export type MaskedScreenshot = {
  /** `data:image/png;base64,...`, at most 2 MiB decoded: what the API takes. */
  dataUrl: string;
  /** The picture's size in pixels. */
  width: number;
  height: number;
  /** The decoded size. */
  bytes: number;
  /** Places where personal data was covered. */
  coveredCount: number;
};

/** What the capture needs of the browser; a test stands in for all of it. */
export type CaptureTools = {
  fontsReady(): Promise<unknown>;
  snapshot(): PageSnapshot;
  paint(page: PageSnapshot, scale: number): Promise<PaintCanvas>;
  toPng(canvas: PaintCanvas): Promise<Blob>;
  toDataUrl(blob: Blob): Promise<string>;
  pixelRatio(): number;
};

const browserTools: CaptureTools = {
  fontsReady: () =>
    typeof document !== "undefined" && document.fonts
      ? document.fonts.ready
      : Promise.resolve(),
  snapshot: () => snapshotPage(),
  paint: (page, scale) => paintSnapshot(page, scale, browserPaintTools),
  toPng: canvasToPng,
  toDataUrl: blobToDataUrl,
  pixelRatio: () =>
    typeof window === "undefined" ? 1 : window.devicePixelRatio || 1,
};

/** Scales to fall back to, largest first, when a PNG is over the size the API takes. */
const FALLBACK_SCALES = [2, 1.5, 1, 0.75, 0.5, 0.35];

/**
 * The display's pixel ratio, between 1 and 2 (text is sharp at 2 and a PNG of
 * a page is far under the limit at 1), cut down so that no side is longer, and
 * no picture holds more pixels, than the API takes; then every fallback below
 * it.
 */
function scalesFor(ratio: number, page: PageSnapshot): number[] {
  const wanted = Math.min(Math.max(ratio, 1), 2);
  const width = Math.max(page.width, 1);
  const height = Math.max(page.height, 1);
  const sideRoom =
    ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_SIDE / Math.max(width, height);
  // A hair under the pixel cap, so rounding the canvas to whole pixels never
  // takes it over.
  const pixelRoom =
    Math.sqrt(
      ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_PIXELS / (width * height),
    ) * 0.999;
  const first = Math.min(wanted, sideRoom, pixelRoom);
  return [first, ...FALLBACK_SCALES.filter((scale) => scale < first)];
}

/**
 * A masked picture of the visible page, or a `CaptureError` that says why
 * not. Nothing is uploaded, stored or logged.
 */
export async function captureMaskedScreenshot(
  tools: Partial<CaptureTools> = {},
): Promise<MaskedScreenshot> {
  const use: CaptureTools = { ...browserTools, ...tools };
  try {
    // One synchronous read, the first thing the call does: the picture is of
    // the page as it was when the admin pressed, not after the panel said it
    // was busy. Everything after this works from the list and never looks at
    // the page again, so a toast fading or a table refetching while the
    // picture is drawn cannot change what is in it.
    const page = use.snapshot();
    // The fonts are for drawing, not for reading: the layout is what it is.
    await use.fontsReady();
    for (const scale of scalesFor(use.pixelRatio(), page)) {
      const canvas = await use.paint(page, scale);
      const png = await use.toPng(canvas);
      if (png.size > ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES) continue;
      const dataUrl = await use.toDataUrl(png);
      const checked = checkProblemReportScreenshot(dataUrl);
      if (!checked.ok) {
        if (checked.reason === "too_large") continue;
        throw new CaptureError("failed");
      }
      return {
        dataUrl,
        width: canvas.width,
        height: canvas.height,
        bytes: checked.bytes,
        coveredCount: page.coveredCount,
      };
    }
    throw new CaptureError("pictureTooLarge");
  } catch (error) {
    // Never a browser's own words: they can name a path or a driver.
    throw error instanceof CaptureError ? error : new CaptureError("failed");
  }
}
