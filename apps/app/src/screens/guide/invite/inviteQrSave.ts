import { drawInviteQr, inviteQrModules } from "./inviteGuideModel";

const QR_FILE_NAME = "gogocash-invite-qr.png";
/* Four white modules all round (the QR quiet zone), 10 pixels a module. */
const QR_MARGIN = 4;
const QR_SCALE = 10;

/**
 * "บันทึก QR" on the web: paints the invite link's QR on a canvas and saves it
 * as a picture. Returns false when the browser cannot (no canvas), so the
 * caller can stay quiet rather than fail in front of the member.
 */
export function saveInviteQrOnWeb(url: string, doc: Document | undefined = globalThis.document): boolean {
  try {
    const canvas = doc?.createElement("canvas");
    const ctx = canvas?.getContext("2d");
    if (!doc || !canvas || !ctx) return false;
    const qr = inviteQrModules(url);
    // Sized before painting: setting a canvas's size clears it.
    const side = (qr.size + QR_MARGIN * 2) * QR_SCALE;
    canvas.width = side;
    canvas.height = side;
    drawInviteQr(ctx, qr, { margin: QR_MARGIN, scale: QR_SCALE });
    const link = doc.createElement("a");
    link.download = QR_FILE_NAME;
    link.href = canvas.toDataURL("image/png");
    link.click();
    return true;
  } catch {
    return false;
  }
}
