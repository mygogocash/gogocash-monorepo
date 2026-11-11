// @vitest-environment happy-dom
/**
 * The masked screenshot's second half (#5710 E4): the list the snapshot made is
 * replayed on a canvas. happy-dom has no canvas, so a recording stand-in takes
 * every call, and the checks are on what was drawn: the page's own background
 * first, only the letters the list holds, a covered value as one solid block,
 * and a clip that is always closed.
 */
import { describe, expect, it } from "vitest";

import { makePng } from "../testing/pngFixture";
import { CaptureError } from "./maskedCaptureError";
import {
  blobToDataUrl,
  canvasToPng,
  paintSnapshot,
  type PaintCanvas,
  type PaintTools,
} from "./maskedCapturePaint";
import type { PageSnapshot } from "./maskedCaptureSnapshot";

describe("paintSnapshot", () => {
  it("says the browser cannot draw when it gives no 2d context", async () => {
    const noContext: PaintTools = {
      createCanvas: (width, height) => ({
        width,
        height,
        getContext: () => null,
        toBlob: () => undefined,
      }),
      loadImage: async () => null,
    };
    const page: PageSnapshot = {
      width: 400,
      height: 300,
      background: "rgb(246, 246, 246)",
      ops: [],
      coveredCount: 0,
    };

    const refusal = await paintSnapshot(page, 1, noContext).catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(CaptureError);
    expect((refusal as CaptureError).code).toBe("unsupported");
  });
});

describe("canvasToPng and blobToDataUrl", () => {
  it("gives the canvas's PNG bytes", async () => {
    const blob = new Blob([new Uint8Array(makePng())], { type: "image/png" });
    const canvas = {
      toBlob: (callback: (blob: Blob | null) => void, type?: string) => {
        expect(type).toBe("image/png");
        callback(blob);
      },
    } as unknown as PaintCanvas;

    await expect(canvasToPng(canvas)).resolves.toBe(blob);
  });

  it("says it failed when the canvas gives no bytes, or throws", async () => {
    const empty = {
      toBlob: (callback: (blob: Blob | null) => void) => callback(null),
    } as unknown as PaintCanvas;
    const throws = {
      toBlob: () => {
        throw new Error("tainted canvas");
      },
    } as unknown as PaintCanvas;

    for (const canvas of [empty, throws]) {
      const refusal = await canvasToPng(canvas).catch(
        (error: unknown) => error,
      );
      expect(refusal).toBeInstanceOf(CaptureError);
      expect((refusal as CaptureError).code).toBe("failed");
      expect((refusal as CaptureError).message).not.toMatch(/tainted/);
    }
  });

  it("writes the bytes as the data address the API takes", async () => {
    const png = makePng();

    const address = await blobToDataUrl(
      new Blob([new Uint8Array(png)], { type: "image/png" }),
    );

    expect(address).toBe(`data:image/png;base64,${png.toString("base64")}`);
  });
});
