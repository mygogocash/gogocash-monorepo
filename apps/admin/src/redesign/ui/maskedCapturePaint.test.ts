// @vitest-environment happy-dom
/**
 * The masked screenshot's second half (#5710 E4): the list the snapshot made is
 * replayed on a canvas. happy-dom has no canvas, so a recording stand-in takes
 * every call, and the checks are on what was drawn: the page's own background
 * first, only the letters the list holds, a covered value as one solid block,
 * and a clip that is always closed.
 */
import { describe, expect, it, vi } from "vitest";

import { makePng } from "../testing/pngFixture";
import { CaptureError } from "./maskedCaptureError";
import {
  blobToDataUrl,
  canvasToPng,
  paintSnapshot,
  type PaintCanvas,
  type PaintTools,
} from "./maskedCapturePaint";
import type { DrawOp, PageSnapshot } from "./maskedCaptureSnapshot";

type Call = [name: string, ...args: unknown[]];

const PROPERTIES = [
  "fillStyle",
  "strokeStyle",
  "globalAlpha",
  "font",
  "textAlign",
  "textBaseline",
  "letterSpacing",
  "lineWidth",
  "lineCap",
  "lineJoin",
  "shadowColor",
  "shadowBlur",
  "shadowOffsetX",
  "shadowOffsetY",
] as const;

/** A canvas that writes down every call and every property it is given. */
function fakeCanvas(
  width: number,
  height: number,
  options: { ascent?: number | null; noLetterSpacing?: boolean } = {},
) {
  const calls: Call[] = [];
  const values: Record<string, unknown> = {};
  const record =
    (name: string) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
    };
  const ctx: Record<string, unknown> = {
    measureText: (text: string) => {
      calls.push(["measureText", text]);
      return {
        fontBoundingBoxAscent:
          options.ascent === null ? undefined : (options.ascent ?? 12),
      };
    },
  };
  for (const name of [
    "save",
    "restore",
    "beginPath",
    "moveTo",
    "lineTo",
    "arcTo",
    "closePath",
    "fill",
    "stroke",
    "clip",
    "fillRect",
    "strokeRect",
    "fillText",
    "drawImage",
    "scale",
    "setLineDash",
    "arc",
  ]) {
    ctx[name] = record(name);
  }
  for (const property of PROPERTIES) {
    if (property === "letterSpacing" && options.noLetterSpacing) continue;
    Object.defineProperty(ctx, property, {
      get: () => values[property],
      set: (value) => {
        values[property] = value;
        calls.push(["set", property, value]);
      },
    });
  }
  const canvas: PaintCanvas = {
    width,
    height,
    getContext: () => ctx as unknown as CanvasRenderingContext2D,
    toBlob: () => undefined,
  };
  return { canvas, calls, values };
}

function tools(
  options: {
    ascent?: number | null;
    noLetterSpacing?: boolean;
    loadImage?: PaintTools["loadImage"];
    noContext?: boolean;
  } = {},
) {
  const made: Array<ReturnType<typeof fakeCanvas>> = [];
  const loadImage = vi.fn(options.loadImage ?? (async () => ({}) as never));
  const paintTools: PaintTools = {
    createCanvas(width, height) {
      const fake = fakeCanvas(width, height, options);
      made.push(fake);
      if (options.noContext) fake.canvas.getContext = () => null;
      return fake.canvas;
    },
    loadImage,
  };
  return { paintTools, made, loadImage };
}

function page(
  ops: DrawOp[],
  overrides: Partial<PageSnapshot> = {},
): PageSnapshot {
  return {
    width: 400,
    height: 300,
    background: "rgb(246, 246, 246)",
    ops,
    coveredCount: 0,
    ...overrides,
  };
}

const RECT = { x: 10, y: 20, w: 100, h: 40 };
const SQUARE: [number, number, number, number] = [0, 0, 0, 0];
const text = (
  glyphs: Array<{ text: string; x: number; top: number; height: number }>,
  overrides: Partial<Extract<DrawOp, { kind: "text" }>> = {},
): DrawOp => ({
  kind: "text",
  font: "15px Inter",
  color: "rgb(34, 48, 43)",
  alpha: 1,
  letterSpacing: "normal",
  baseline: "ascent",
  glyphs,
  ...overrides,
});
const names = (calls: Call[]) => calls.map((call) => call[0]);

describe("paintSnapshot", () => {
  it("makes a canvas of the page's size at the scale, fills it with the page's own background, then scales", async () => {
    const stand = tools();

    const canvas = await paintSnapshot(page([]), 2, stand.paintTools);

    expect(canvas.width).toBe(800);
    expect(canvas.height).toBe(600);
    const { calls } = stand.made[0];
    expect(calls.slice(0, 3)).toEqual([
      ["set", "fillStyle", "rgb(246, 246, 246)"],
      ["fillRect", 0, 0, 800, 600],
      ["scale", 2, 2],
    ]);
  });

  it("says the browser cannot draw when it gives no 2d context", async () => {
    const stand = tools({ noContext: true });

    const refusal = await paintSnapshot(page([]), 1, stand.paintTools).catch(
      (error: unknown) => error,
    );

    expect(refusal).toBeInstanceOf(CaptureError);
    expect((refusal as CaptureError).code).toBe("unsupported");
  });

  describe("covered data and left-out pictures", () => {
    it("draws a block as one solid fill of one colour, at its box, with no text", async () => {
      const stand = tools();
      const ops: DrawOp[] = [
        { kind: "block", rect: RECT, radii: [4, 4, 4, 4], alpha: 1 },
      ];

      await paintSnapshot(page(ops), 1, stand.paintTools);

      const { calls } = stand.made[0];
      expect(names(calls)).not.toContain("fillText");
      const fillAt = calls.findIndex((call) => call[0] === "fill");
      expect(fillAt).toBeGreaterThan(0);
      const colour = calls
        .slice(0, fillAt)
        .filter((call) => call[0] === "set" && call[1] === "fillStyle")
        .pop();
      expect(colour?.[2]).toBe("rgb(107, 114, 128)");
      expect(names(calls).filter((name) => name === "fill")).toHaveLength(1);
      expect(calls).toContainEqual(["moveTo", 14, 20]);
    });

    it("draws a left-out picture as a box with crossed corners", async () => {
      const stand = tools();

      await paintSnapshot(
        page([{ kind: "media", rect: RECT, radii: SQUARE, alpha: 1 }]),
        1,
        stand.paintTools,
      );

      const { calls } = stand.made[0];
      expect(calls).toContainEqual(["moveTo", 10, 20]);
      expect(calls).toContainEqual(["lineTo", 110, 60]);
      expect(calls).toContainEqual(["moveTo", 110, 20]);
      expect(calls).toContainEqual(["lineTo", 10, 60]);
      expect(names(calls)).not.toContain("drawImage");
    });
  });

  describe("boxes", () => {
    it("applies the alpha and a fill's first shadow, scaling the shadow's offsets with the canvas", async () => {
      const stand = tools();
      const ops: DrawOp[] = [
        {
          kind: "fill",
          rect: RECT,
          radii: SQUARE,
          color: "rgb(255, 255, 255)",
          alpha: 0.5,
          shadows: [
            { x: 1, y: 4, blur: 6, spread: 0, color: "rgba(0, 0, 0, 0.1)" },
            { x: 9, y: 9, blur: 9, spread: 0, color: "rgb(1, 2, 3)" },
          ],
        },
      ];

      await paintSnapshot(page(ops), 2, stand.paintTools);

      const { calls } = stand.made[0];
      expect(calls).toContainEqual(["set", "globalAlpha", 0.5]);
      expect(calls).toContainEqual([
        "set",
        "shadowColor",
        "rgba(0, 0, 0, 0.1)",
      ]);
      expect(calls).toContainEqual(["set", "shadowBlur", 12]);
      expect(calls).toContainEqual(["set", "shadowOffsetX", 2]);
      expect(calls).toContainEqual(["set", "shadowOffsetY", 8]);
      // One fill, not one per shadow: a translucent box is not drawn twice.
      expect(names(calls).filter((name) => name === "fill")).toHaveLength(1);
      expect(JSON.stringify(calls)).not.toContain("rgb(1, 2, 3)");
    });

    it("strokes one border all round as a single line along the middle of it", async () => {
      const stand = tools();
      const side = {
        width: 2,
        color: "rgb(233, 236, 235)",
        style: "solid" as const,
      };
      const ops: DrawOp[] = [
        {
          kind: "stroke",
          rect: RECT,
          radii: [8, 8, 8, 8],
          sides: [side, side, side, side],
          alpha: 1,
        },
      ];

      await paintSnapshot(page(ops), 1, stand.paintTools);

      const { calls } = stand.made[0];
      expect(names(calls).filter((name) => name === "stroke")).toHaveLength(1);
      expect(calls).toContainEqual(["set", "lineWidth", 2]);
      expect(calls).toContainEqual([
        "set",
        "strokeStyle",
        "rgb(233, 236, 235)",
      ]);
      // Inset by half the line, its corners smaller by the same.
      expect(calls).toContainEqual(["moveTo", 18, 21]);
    });

    it("draws sides that differ as bars along their edges", async () => {
      const stand = tools();
      const none = { width: 0, color: "rgb(0, 0, 0)", style: "solid" as const };
      const rule = {
        width: 1,
        color: "rgb(200, 200, 200)",
        style: "solid" as const,
      };
      const ops: DrawOp[] = [
        {
          kind: "stroke",
          rect: RECT,
          radii: SQUARE,
          sides: [none, none, rule, none],
          alpha: 1,
        },
      ];

      await paintSnapshot(page(ops), 1, stand.paintTools);

      const { calls } = stand.made[0];
      expect(calls.filter((call) => call[0] === "fillRect").slice(1)).toEqual([
        ["fillRect", 10, 59, 100, 1],
      ]);
      expect(names(calls)).not.toContain("stroke");
    });

    it("dashes a dashed border", async () => {
      const stand = tools();
      const dashed = {
        width: 1,
        color: "rgb(0, 0, 0)",
        style: "dashed" as const,
      };
      await paintSnapshot(
        page([
          {
            kind: "stroke",
            rect: RECT,
            radii: SQUARE,
            sides: [dashed, dashed, dashed, dashed],
            alpha: 1,
          },
        ]),
        1,
        stand.paintTools,
      );

      expect(stand.made[0].calls).toContainEqual(["setLineDash", [3, 2]]);
    });
  });

  describe("clips", () => {
    it("saves and clips on the way in, restores on the way out, and leaves nothing clipped", async () => {
      const stand = tools();
      const ops: DrawOp[] = [
        { kind: "clip", rect: RECT, radii: SQUARE },
        text([{ text: "a", x: 12, top: 22, height: 16 }]),
        { kind: "unclip" },
        text([{ text: "b", x: 200, top: 22, height: 16 }]),
        // A list that is not balanced still ends with nothing clipped.
        { kind: "clip", rect: RECT, radii: SQUARE },
      ];

      await paintSnapshot(page(ops), 1, stand.paintTools);

      const { calls } = stand.made[0];
      const saves = names(calls).filter((name) => name === "save").length;
      const restores = names(calls).filter((name) => name === "restore").length;
      expect(saves).toBe(restores);
      expect(names(calls).filter((name) => name === "clip")).toHaveLength(2);
      const clipAt = names(calls).indexOf("clip");
      const aAt = calls.findIndex(
        (call) => call[0] === "fillText" && call[1] === "a",
      );
      const bAt = calls.findIndex(
        (call) => call[0] === "fillText" && call[1] === "b",
      );
      expect(clipAt).toBeLessThan(aAt);
      // Between the first clip and "b" there is a restore that ends it.
      expect(names(calls).slice(aAt, bAt)).toContain("restore");
    });

    it("ignores an unclip with nothing to end", async () => {
      const stand = tools();

      await paintSnapshot(page([{ kind: "unclip" }]), 1, stand.paintTools);

      expect(names(stand.made[0].calls)).not.toContain("restore");
    });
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
