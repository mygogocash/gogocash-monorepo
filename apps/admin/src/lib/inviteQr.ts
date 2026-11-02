/**
 * Admin invite QR (#3482): encode the exact invite link Copy copies, in the
 * browser, with no network. `uqr` is loaded only when a Referrals surface asks
 * for a draw or download.
 */

/** Error correction M (or higher): a printed copy still scans. */
export const INVITE_QR_ECC = "M" as const;

/** Quiet zone of four modules all round (the QR standard minimum). */
export const INVITE_QR_BORDER = 4;

/** Pixels per module when painting the downloadable PNG. */
export const INVITE_QR_SCALE = 8;

/** Always dark-on-white so the mark scans in light and dark admin chrome. */
export const INVITE_QR_DARK = "#000000";
export const INVITE_QR_LIGHT = "#ffffff";

export function inviteQrFileName(code: string): string {
  return `gogocash-invite-${code}.png`;
}

/**
 * A printed QR of the localhost fallback would be dead. Hide the mark and the
 * download when the invite base is not https; the text link still shows.
 */
export function canDrawInviteQr(inviteUrl: string): boolean {
  return /^https:\/\//i.test(inviteUrl);
}

/** The exact string the QR encodes — same as the Copy invite-link value. */
export function inviteQrEncodedText(inviteUrl: string): string | null {
  return canDrawInviteQr(inviteUrl) ? inviteUrl : null;
}

type UqrModule = typeof import("uqr");

let uqrPromise: Promise<UqrModule> | null = null;

/** Dynamic import so the rest of the member page does not grow for `uqr`. */
export function loadInviteQrEncoder(): Promise<UqrModule> {
  uqrPromise ??= import("uqr");
  return uqrPromise;
}

export type InviteQrMatrix = {
  /** Exact invite URL that was encoded. */
  text: string;
  size: number;
  data: boolean[][];
};

export async function encodeInviteQr(
  inviteUrl: string,
): Promise<InviteQrMatrix | null> {
  const text = inviteQrEncodedText(inviteUrl);
  if (!text) return null;
  const { encode } = await loadInviteQrEncoder();
  const result = encode(text, {
    ecc: INVITE_QR_ECC,
    border: INVITE_QR_BORDER,
  });
  return { text, size: result.size, data: result.data };
}

export function paintInviteQr(
  ctx: CanvasRenderingContext2D,
  matrix: Pick<InviteQrMatrix, "size" | "data">,
  scale: number = INVITE_QR_SCALE,
): void {
  const side = matrix.size * scale;
  ctx.fillStyle = INVITE_QR_LIGHT;
  ctx.fillRect(0, 0, side, side);
  ctx.fillStyle = INVITE_QR_DARK;
  for (let y = 0; y < matrix.size; y += 1) {
    const row = matrix.data[y];
    for (let x = 0; x < matrix.size; x += 1) {
      if (row[x]) ctx.fillRect(x * scale, y * scale, scale, scale);
    }
  }
}

/**
 * Paint the invite QR onto a PNG and trigger a download named
 * `gogocash-invite-<CODE>.png`. Returns false when the browser cannot canvas.
 */
export async function downloadInviteQrPng(
  inviteUrl: string,
  code: string,
  doc: Document | undefined = globalThis.document,
): Promise<boolean> {
  const matrix = await encodeInviteQr(inviteUrl);
  if (!matrix || !doc || !code) return false;
  const canvas = doc.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return false;
  const side = matrix.size * INVITE_QR_SCALE;
  canvas.width = side;
  canvas.height = side;
  paintInviteQr(ctx, matrix);
  const link = doc.createElement("a");
  link.download = inviteQrFileName(code);
  link.href = canvas.toDataURL("image/png");
  link.click();
  return true;
}
