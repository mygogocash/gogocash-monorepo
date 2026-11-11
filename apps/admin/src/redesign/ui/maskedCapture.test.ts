// @vitest-environment happy-dom
/**
 * The masked screenshot as the panel calls it (#5710 E4): wait for the fonts,
 * read the page once, draw at the largest scale that gives a PNG the API takes,
 * and say plainly why when none does. The reading and the drawing have their
 * own tests (`maskedCaptureSnapshot.test.ts`, `maskedCapturePaint.test.ts`);
 * here both are stood in for, so each rule of the loop is forced.
 */
import {
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_PIXELS,
  ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_SIDE,
  checkProblemReportScreenshot,
} from "@gogocash/contracts";
import { describe, expect, it, vi } from "vitest";

import { makePng } from "../testing/pngFixture";
import { captureMaskedScreenshot } from "./maskedCapture";
import { CaptureError } from "./maskedCaptureError";
import type { PageSnapshot } from "./maskedCaptureSnapshot";

const CAP = ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_BYTES;

function snapshot(overrides: Partial<PageSnapshot> = {}): PageSnapshot {
  return {
    width: 1280,
    height: 800,
    background: "#ffffff",
    ops: [],
    coveredCount: 3,
    ...overrides,
  };
}

function blobOf(bytes: Buffer): Blob {
  return new Blob([new Uint8Array(bytes)], { type: "image/png" });
}

/**
 * Stand-ins for the browser. `sizes` is the PNG size each attempt gets, in
 * order; `paint` and `toPng` record what they were asked for.
 */
function tools(
  options: {
    sizes?: number[];
    ratio?: number;
    page?: PageSnapshot;
    toDataUrl?: (blob: Blob) => Promise<string>;
  } = {},
) {
  const { sizes = [0], ratio = 2, page = snapshot() } = options;
  const attempts: number[] = [];
  const read = vi.fn(() => page);
  const paint = vi.fn(async (_page: PageSnapshot, scale: number) => {
    attempts.push(scale);
    return {
      width: Math.round(page.width * scale),
      height: Math.round(page.height * scale),
      getContext: () => null,
      toBlob: () => undefined,
    };
  });
  let n = 0;
  const toPng = vi.fn(async () => {
    const size = sizes[Math.min(n, sizes.length - 1)];
    n += 1;
    return blobOf(makePng({ totalBytes: size }));
  });
  return {
    attempts,
    read,
    paint,
    toPng,
    fontsReady: vi.fn(async (): Promise<void> => undefined),
    tools: {
      fontsReady: vi.fn(async (): Promise<void> => undefined),
      snapshot: read,
      paint,
      toPng,
      toDataUrl:
        options.toDataUrl ??
        (async (blob: Blob) =>
          `data:image/png;base64,${Buffer.from(await blob.arrayBuffer()).toString("base64")}`),
      pixelRatio: () => ratio,
    },
  };
}

describe("captureMaskedScreenshot", () => {
  it("reads the page in the call itself, without waiting for the fonts, and returns a PNG the API's own check takes", async () => {
    const stand = tools();
    let fontsLoaded: () => void = () => undefined;
    stand.tools.fontsReady.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          fontsLoaded = resolve;
        }),
    );

    const taking = captureMaskedScreenshot(stand.tools);

    // The fonts have not arrived, and the page has already been read: a caller
    // that updates its own screen next is not in the picture. Nothing is drawn
    // until the fonts are in.
    expect(stand.read).toHaveBeenCalledTimes(1);
    expect(stand.paint).not.toHaveBeenCalled();
    fontsLoaded();
    const shot = await taking;

    expect(stand.paint).toHaveBeenCalled();
    expect(checkProblemReportScreenshot(shot.dataUrl)).toEqual({
      ok: true,
      bytes: shot.bytes,
    });
    expect(shot).toMatchObject({
      width: 2560,
      height: 1600,
      coveredCount: 3,
    });
  });

  it("reads the page once however many sizes it tries, and draws from that reading only", async () => {
    const stand = tools({ sizes: [CAP + 1, CAP + 1, 5_000] });

    await captureMaskedScreenshot(stand.tools);

    expect(stand.read).toHaveBeenCalledTimes(1);
    expect(stand.paint).toHaveBeenCalledTimes(3);
    for (const call of stand.paint.mock.calls) {
      expect(call[0]).toBe(stand.read.mock.results[0].value);
    }
  });

  it("starts at the display's pixel ratio, never above 2, and never below 1", async () => {
    for (const [ratio, first] of [
      [3, 2],
      [2, 2],
      [1.5, 1.5],
      [1, 1],
      [0.5, 1],
    ] as const) {
      const stand = tools({ ratio });
      await captureMaskedScreenshot(stand.tools);
      expect(stand.attempts[0]).toBe(first);
    }
  });

  it("tries smaller scales until the PNG is at most 2 MiB", async () => {
    const stand = tools({ sizes: [CAP + 1, CAP + 1, CAP] });

    const shot = await captureMaskedScreenshot(stand.tools);

    expect(stand.attempts).toEqual([2, 1.5, 1]);
    expect(shot.bytes).toBe(CAP);
    expect(shot.width).toBe(1280);
  });

  it("says the picture is too large when no scale fits", async () => {
    const stand = tools({ sizes: [CAP + 1] });

    const refusal = await captureMaskedScreenshot(stand.tools).catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(CaptureError);
    expect((refusal as CaptureError).code).toBe("pictureTooLarge");
    expect((refusal as CaptureError).message).toMatch(/too large to send/);
    // Every smaller scale was tried first: 2, 1.5, 1, 0.75, 0.5 and 0.35.
    expect(stand.attempts).toEqual([2, 1.5, 1, 0.75, 0.5, 0.35]);
  });

  it("never draws a side longer than the API accepts, on a very wide window", async () => {
    const side = ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_SIDE;
    const stand = tools({ page: snapshot({ width: 12_000, height: 900 }) });

    const shot = await captureMaskedScreenshot(stand.tools);

    expect(stand.attempts[0]).toBeLessThanOrEqual(side / 12_000);
    expect(Math.max(shot.width, shot.height)).toBeLessThanOrEqual(side);
  });

  it("never draws more pixels than the API accepts, on a large window at twice its size", async () => {
    // 3440 x 1440 at 2 is 19.8 million pixels; the API takes 16.8 million.
    const stand = tools({ page: snapshot({ width: 3440, height: 1440 }) });

    const shot = await captureMaskedScreenshot(stand.tools);

    expect(stand.attempts[0]).toBeLessThan(2);
    expect(stand.attempts[0]).toBeGreaterThan(1.8);
    expect(shot.width * shot.height).toBeLessThanOrEqual(
      ADMIN_V2_PROBLEM_REPORT_SCREENSHOT_MAX_PIXELS,
    );
  });

  it("passes a refusal from the reading through as it is", async () => {
    const stand = tools();
    stand.read.mockImplementation(() => {
      throw new CaptureError("pageTooLarge");
    });

    const refusal = await captureMaskedScreenshot(stand.tools).catch(
      (error: unknown) => error,
    );

    expect((refusal as CaptureError).code).toBe("pageTooLarge");
    expect(stand.paint).not.toHaveBeenCalled();
  });

  it("turns anything else that goes wrong into plain words, never the browser's", async () => {
    const stand = tools();
    stand.paint.mockRejectedValue(
      new Error("GPU process crashed at /Users/somchai/secret.so"),
    );

    const refusal = await captureMaskedScreenshot(stand.tools).catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(CaptureError);
    expect((refusal as CaptureError).code).toBe("failed");
    expect((refusal as CaptureError).message).not.toMatch(/GPU|somchai|secret/);
  });

  it("does not return a picture the API would refuse", async () => {
    const stand = tools({
      toDataUrl: async () => "data:image/jpeg;base64,/9j/4AAQ",
    });

    const refusal = await captureMaskedScreenshot(stand.tools).catch(
      (error: unknown) => error,
    );

    expect((refusal as CaptureError).code).toBe("failed");
  });

  it("works with the real fonts, reading and encoding when nothing is stood in for", async () => {
    // happy-dom has no canvas, so the real drawing reports it cannot; the
    // point is that the defaults are wired and answer in plain words.
    const refusal = await captureMaskedScreenshot().catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(CaptureError);
    expect((refusal as CaptureError).message).toMatch(/\.$/);
  });
});
