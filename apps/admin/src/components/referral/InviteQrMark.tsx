"use client";

import { useEffect, useRef, useState } from "react";

import {
  canDrawInviteQr,
  encodeInviteQr,
  INVITE_QR_DARK,
  INVITE_QR_LIGHT,
  paintInviteQr,
  type InviteQrMatrix,
} from "@/lib/inviteQr";

type Props = {
  /** Exact invite URL the Copy button copies. */
  inviteUrl: string;
  /** Pixel size of the square mark (redesign draws 110). */
  size?: number;
  className?: string;
};

/**
 * Dark-on-white QR of the invite link. Loads `uqr` only when this mark mounts
 * (Referrals tab / page open). Encodes exactly `inviteUrl`.
 */
export default function InviteQrMark({
  inviteUrl,
  size = 110,
  className,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [matrix, setMatrix] = useState<InviteQrMatrix | null>(null);
  const drawable = canDrawInviteQr(inviteUrl);

  useEffect(() => {
    if (!drawable) return;
    let cancelled = false;
    void encodeInviteQr(inviteUrl).then((next) => {
      if (!cancelled) setMatrix(next);
    });
    return () => {
      cancelled = true;
    };
  }, [inviteUrl, drawable]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !matrix || matrix.text !== inviteUrl) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const scale = size / matrix.size;
    canvas.width = size;
    canvas.height = size;
    paintInviteQr(ctx, matrix, scale);
  }, [matrix, size, inviteUrl]);

  if (!drawable) return null;

  return (
    <canvas
      ref={canvasRef}
      role="img"
      aria-label="Invite link QR code"
      width={size}
      height={size}
      // dark-ok: QR must stay black on white in both admin themes so it scans.
      className={className}
      style={{
        width: size,
        height: size,
        backgroundColor: INVITE_QR_LIGHT,
        color: INVITE_QR_DARK,
        imageRendering: "pixelated",
      }}
    />
  );
}
