import { CaptureError } from "./maskedCaptureError";
import type { DrawOp, PageSnapshot } from "./maskedCaptureSnapshot";
import type { BorderSide, Radii, Rect } from "./maskedCaptureStyle";

/**
 * The second half of the masked screenshot (#5710 E4): replays the list the
 * snapshot made (`maskedCaptureSnapshot.ts`) onto a canvas, and turns the
 * canvas into a PNG.
 *
 * This half never looks at the page. Every word it draws is a letter the list
 * holds, so nothing the snapshot left out can come back here: a covered value
 * is a solid block, and `fillText` is called with the list's own strings and
 * nothing else (`e2e/width-harness/masked-capture.spec.ts` hooks `fillText` in
 * a real browser to prove it).
 *
 * The one thing that waits is an inline icon: its markup is drawn as an image
 * from a `data:` address, so nothing is fetched from anywhere, and the same
 * icon on a page is decoded once.
 */

// design-ok: these are what the picture is drawn with, not how the admin looks.
// The cover for personal data is one flat mid grey that shows on a light page and
// a dark one; the stand-in for a left-out picture is a faint grey box.
const BLOCK_COLOR = "rgb(107, 114, 128)";
const MEDIA_FILL = "rgba(128, 128, 128, 0.18)";
const MEDIA_LINE = "rgba(128, 128, 128, 0.55)";
/** Distinct icons decoded for one page; a page with more draws the rest as outlines. */
const MAX_ICONS = 400;

/** What the replay needs of a canvas: the part of `HTMLCanvasElement` it uses. */
export type PaintCanvas = {
  width: number;
  height: number;
  getContext(kind: "2d"): CanvasRenderingContext2D | null;
  toBlob(callback: (blob: Blob | null) => void, type?: string): void;
};

/** What the replay needs of the browser; a test stands in for both. */
export type PaintTools = {
  createCanvas(width: number, height: number): PaintCanvas;
  loadImage(address: string): Promise<CanvasImageSource | null>;
};

export const browserPaintTools: PaintTools = {
  createCanvas(width, height) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
  },
  loadImage(address) {
    return new Promise((resolve) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => resolve(null);
      image.src = address;
    });
  },
};

/** A rounded box as a path: arcs only, so it needs no `roundRect` (Safari before 16). */
function boxPath(
  ctx: CanvasRenderingContext2D,
  rect: Rect,
  radii: Radii,
): void {
  const { x, y, w, h } = rect;
  const [tl, tr, br, bl] = radii;
  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  ctx.arcTo(x + w, y, x + w, y + tr, tr);
  ctx.lineTo(x + w, y + h - br);
  ctx.arcTo(x + w, y + h, x + w - br, y + h, br);
  ctx.lineTo(x + bl, y + h);
  ctx.arcTo(x, y + h, x, y + h - bl, bl);
  ctx.lineTo(x, y + tl);
  ctx.arcTo(x, y, x + tl, y, tl);
  ctx.closePath();
}

function dashFor(side: BorderSide): number[] {
  if (side.style === "dashed") return [side.width * 3, side.width * 2];
  if (side.style === "dotted") return [side.width, side.width];
  return [];
}

function sameSide(a: BorderSide, b: BorderSide): boolean {
  return a.width === b.width && a.color === b.color && a.style === b.style;
}

function drawStroke(
  ctx: CanvasRenderingContext2D,
  op: Extract<DrawOp, { kind: "stroke" }>,
): void {
  const [top, right, bottom, left] = op.sides;
  ctx.globalAlpha = op.alpha;
  if (sameSide(top, right) && sameSide(top, bottom) && sameSide(top, left)) {
    // One border all round: a single stroke along the middle of the line.
    const half = top.width / 2;
    boxPath(
      ctx,
      {
        x: op.rect.x + half,
        y: op.rect.y + half,
        w: Math.max(0, op.rect.w - top.width),
        h: Math.max(0, op.rect.h - top.width),
      },
      op.radii.map((r) => Math.max(0, r - half)) as Radii,
    );
    ctx.lineWidth = top.width;
    ctx.strokeStyle = top.color;
    ctx.setLineDash(dashFor(top));
    ctx.stroke();
    ctx.setLineDash([]);
    return;
  }
  // Sides that differ (a rule under a header): each is a bar along its edge.
  const { x, y, w, h } = op.rect;
  const bar = (
    side: BorderSide,
    bx: number,
    by: number,
    bw: number,
    bh: number,
  ) => {
    if (side.width <= 0) return;
    ctx.fillStyle = side.color;
    ctx.fillRect(bx, by, bw, bh);
  };
  bar(top, x, y, w, top.width);
  bar(bottom, x, y + h - bottom.width, w, bottom.width);
  bar(left, x, y, left.width, h);
  bar(right, x + w - right.width, y, right.width, h);
}

function drawText(
  ctx: CanvasRenderingContext2D,
  op: Extract<DrawOp, { kind: "text" }>,
  ascents: Map<string, number>,
): void {
  ctx.font = op.font;
  ctx.fillStyle = op.color;
  ctx.globalAlpha = op.alpha;
  ctx.textAlign = op.align ?? "left";
  ctx.textBaseline = op.baseline === "middle" ? "middle" : "alphabetic";
  if ("letterSpacing" in ctx) {
    (ctx as unknown as { letterSpacing: string }).letterSpacing =
      op.letterSpacing === "normal" ? "0px" : op.letterSpacing;
  }
  let ascent = ascents.get(op.font);
  if (ascent === undefined) {
    const measured = ctx.measureText("M").fontBoundingBoxAscent;
    ascent = typeof measured === "number" ? measured : Number.NaN;
    ascents.set(op.font, ascent);
  }
  for (const glyph of op.glyphs) {
    if (glyph.text.trim() === "") continue;
    const y =
      op.baseline === "middle"
        ? glyph.top + glyph.height / 2
        : glyph.top + (Number.isFinite(ascent) ? ascent : glyph.height * 0.8);
    ctx.fillText(glyph.text, glyph.x, y);
  }
}

function iconAddress(markup: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(markup)}`;
}

async function loadIcons(
  ops: readonly DrawOp[],
  tools: PaintTools,
): Promise<Map<string, CanvasImageSource | null>> {
  const markups = new Set<string>();
  for (const op of ops) {
    if (op.kind === "svg" && markups.size < MAX_ICONS) markups.add(op.markup);
  }
  const loaded = await Promise.all(
    [...markups].map(
      async (markup) =>
        [markup, await tools.loadImage(iconAddress(markup))] as const,
    ),
  );
  return new Map(loaded);
}

function replay(
  ctx: CanvasRenderingContext2D,
  ops: readonly DrawOp[],
  scale: number,
  icons: Map<string, CanvasImageSource | null>,
): void {
  const ascents = new Map<string, number>();
  let clips = 0;
  for (const op of ops) {
    switch (op.kind) {
      case "fill": {
        ctx.save();
        ctx.globalAlpha = op.alpha;
        ctx.fillStyle = op.color;
        const shadow = op.shadows[0];
        if (shadow) {
          // Shadow offsets are not scaled with the canvas, so they are here.
          ctx.shadowColor = shadow.color;
          ctx.shadowBlur = shadow.blur * scale;
          ctx.shadowOffsetX = shadow.x * scale;
          ctx.shadowOffsetY = shadow.y * scale;
        }
        boxPath(ctx, op.rect, op.radii);
        ctx.fill();
        ctx.restore();
        break;
      }
      case "stroke":
        ctx.save();
        drawStroke(ctx, op);
        ctx.restore();
        break;
      case "text":
        ctx.save();
        drawText(ctx, op, ascents);
        ctx.restore();
        break;
      case "block":
        ctx.save();
        ctx.globalAlpha = op.alpha;
        ctx.fillStyle = BLOCK_COLOR;
        boxPath(ctx, op.rect, op.radii);
        ctx.fill();
        ctx.restore();
        break;
      case "media": {
        ctx.save();
        ctx.globalAlpha = op.alpha;
        boxPath(ctx, op.rect, op.radii);
        ctx.fillStyle = MEDIA_FILL;
        ctx.fill();
        ctx.strokeStyle = MEDIA_LINE;
        ctx.lineWidth = 1;
        ctx.stroke();
        // Crossed corners: the usual mark of a picture that is not shown.
        const { x, y, w, h } = op.rect;
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x + w, y + h);
        ctx.moveTo(x + w, y);
        ctx.lineTo(x, y + h);
        ctx.stroke();
        ctx.restore();
        break;
      }
      case "mark": {
        ctx.save();
        ctx.globalAlpha = op.alpha;
        ctx.strokeStyle = op.color;
        ctx.fillStyle = op.color;
        const { x, y, w, h } = op.rect;
        ctx.beginPath();
        if (op.shape === "dot") {
          ctx.arc(x + w / 2, y + h / 2, Math.min(w, h) * 0.22, 0, Math.PI * 2);
          ctx.fill();
        } else {
          ctx.lineWidth = Math.max(1.5, Math.min(w, h) * 0.14);
          ctx.lineCap = "round";
          ctx.lineJoin = "round";
          ctx.moveTo(x + w * 0.24, y + h * 0.54);
          ctx.lineTo(x + w * 0.43, y + h * 0.72);
          ctx.lineTo(x + w * 0.78, y + h * 0.3);
          ctx.stroke();
        }
        ctx.restore();
        break;
      }
      case "svg": {
        ctx.save();
        ctx.globalAlpha = op.alpha;
        const icon = icons.get(op.markup);
        if (icon) {
          ctx.drawImage(icon, op.rect.x, op.rect.y, op.rect.w, op.rect.h);
        } else {
          ctx.strokeStyle = MEDIA_LINE;
          ctx.lineWidth = 1;
          ctx.strokeRect(op.rect.x, op.rect.y, op.rect.w, op.rect.h);
        }
        ctx.restore();
        break;
      }
      case "clip":
        ctx.save();
        boxPath(ctx, op.rect, op.radii);
        ctx.clip();
        clips += 1;
        break;
      case "unclip":
        if (clips > 0) {
          ctx.restore();
          clips -= 1;
        }
        break;
    }
  }
  // A list is balanced, but a canvas left clipped would hide whatever follows.
  while (clips > 0) {
    ctx.restore();
    clips -= 1;
  }
}

/**
 * Draws `snapshot` at `scale` (1 is one pixel to a CSS pixel) on a new canvas.
 * The page's own background first, so a PNG never has see-through corners.
 */
export async function paintSnapshot(
  snapshot: PageSnapshot,
  scale: number,
  tools: PaintTools = browserPaintTools,
): Promise<PaintCanvas> {
  const canvas = tools.createCanvas(
    Math.max(1, Math.round(snapshot.width * scale)),
    Math.max(1, Math.round(snapshot.height * scale)),
  );
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new CaptureError("unsupported");
  ctx.fillStyle = snapshot.background;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const icons = await loadIcons(snapshot.ops, tools);
  ctx.scale(scale, scale);
  replay(ctx, snapshot.ops, scale, icons);
  return canvas;
}

/** The canvas as PNG bytes. */
export function canvasToPng(canvas: PaintCanvas): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      canvas.toBlob((blob) => {
        if (blob) resolve(blob);
        else reject(new CaptureError("failed"));
      }, "image/png");
    } catch {
      reject(new CaptureError("failed"));
    }
  });
}

/** The bytes as a `data:image/png;base64,` address, the form the API takes. */
export function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === "string"
        ? resolve(reader.result)
        : reject(new CaptureError("failed"));
    reader.onerror = () => reject(new CaptureError("failed"));
    reader.readAsDataURL(blob);
  });
}
