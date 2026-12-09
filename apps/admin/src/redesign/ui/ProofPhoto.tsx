"use client";

import { useRef, useState } from "react";

import type { DateInput } from "@/lib/dateFormat";
import { safeMediaSrc } from "@/lib/securityPrimitives";

import { FrameIcon } from "../frame/frameIcons";
import { formatDateTimeLine } from "../format";
import Button, { buttonClasses } from "./Button";
import Dialog from "./Dialog";
import { KitPresence } from "./MotionRoot";

export type Proof = {
  key: string;
  /** The kind of proof, capital first: "Order page", "Payment slip". */
  label: string;
  src: string;
  /** For the viewer's meta line and the saved file's name. */
  fileName?: string;
  uploadedAt?: DateInput;
  /** "the member" reads "Uploaded by the member". */
  uploadedBy?: string;
};

type Props = {
  photos: readonly Proof[];
  /** The brand, for the viewer title "Payment slip · Shopee TH". */
  brand?: string;
  /**
   * Saves a photo. Without it, Save is a plain download link to `src`
   * (the approved pages left it a no-op).
   */
  onSave?: (photo: Proof) => void;
};

function lowerFirst(text: string) {
  return text.charAt(0).toLowerCase() + text.slice(1);
}

function metaLine(photo: Proof) {
  return [
    photo.uploadedBy ? `Uploaded by ${photo.uploadedBy}` : null,
    photo.uploadedAt !== undefined
      ? formatDateTimeLine(photo.uploadedAt)
      : null,
    photo.fileName ?? null,
  ]
    .filter(Boolean)
    .join(" · ");
}

const ICON_LINK =
  "inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-ggc-sm text-ggc-ink-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ggc-focus";

function SaveIcon({
  photo,
  onSave,
}: {
  photo: Proof;
  onSave?: Props["onSave"];
}) {
  const label = `Save ${lowerFirst(photo.label)} photo`;
  if (onSave) {
    return (
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={() => onSave(photo)}
        className={`${ICON_LINK} border-0 bg-transparent p-0`}
      >
        <FrameIcon name="download" size={14} />
      </button>
    );
  }
  const safeHref = safeMediaSrc(photo.src, { allowData: false });
  if (!safeHref) return null;
  return (
    <a
      href={safeHref}
      download={photo.fileName ?? true}
      aria-label={label}
      title={label}
      className={ICON_LINK}
    >
      <FrameIcon name="download" size={14} />
    </a>
  );
}

/**
 * The ProofPhoto card: a 100 x 76 thumbnail per proof photo with its label and
 * a 24px save button; a thumbnail opens a viewer with the title, who uploaded
 * it, when, and the file name. No photos reads "No proof attached".
 *
 * The viewer is drawn in the kit Dialog (#5467, founder 4 Nov: the standard
 * look), so it takes the shell's rules: drawn at the body, Tab wraps, a press
 * on the dimmed page is held, focus goes in on its first control and back to
 * the thumbnail, and Escape is heard before a claim panel behind it.
 *
 * Motion (#5709 M2): inside the frame's loaded MotionRoot the viewer leaves
 * with the Dialog's exit (KitPresence). Focus is back on the thumbnail at
 * once, and the leaving viewer is inert and hidden from assistive tech.
 */
export default function ProofPhoto({ photos, brand, onSave }: Props) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  // Each opening is numbered, so a viewer opened while the last still fades
  // is a new one, never the leaving one again.
  const [opening, setOpening] = useState(0);
  const open = photos.find((photo) => photo.key === openKey) ?? null;
  // The thumbnail that opened the viewer: the Dialog's return focus when
  // nothing had focus as it opened (Safari does not focus a clicked button).
  const returnRef = useRef<HTMLButtonElement | null>(null);

  if (photos.length === 0) {
    return (
      <span className="text-ggc-body text-ggc-ink-muted">
        No proof attached
      </span>
    );
  }

  const close = () => setOpenKey(null);

  return (
    <>
      <span className="flex flex-wrap gap-2 py-1">
        {photos.map((photo) => {
          const safeSrc = safeMediaSrc(photo.src);
          return (
            <span key={photo.key} className="flex w-[100px] flex-col gap-1">
              <button
                type="button"
                aria-label={`View ${lowerFirst(photo.label)} photo`}
                title={`View ${lowerFirst(photo.label)} photo`}
                onClick={(event) => {
                  returnRef.current = event.currentTarget;
                  setOpenKey(photo.key);
                  setOpening((n) => n + 1);
                }}
                className="rounded-ggc-md border-ggc-line bg-ggc-subtle focus-visible:outline-ggc-focus block h-[76px] w-[100px] cursor-zoom-in overflow-hidden border p-0 focus-visible:outline-2 focus-visible:outline-offset-2"
              >
                {safeSrc ? (
                  // eslint-disable-next-line @next/next/no-img-element -- proof photos are signed upload URLs, not optimisable assets
                  <img
                    src={safeSrc}
                    alt=""
                    className="h-full w-full object-cover object-top"
                  />
                ) : null}
              </button>
              <span className="text-ggc-caption text-ggc-ink-muted flex items-center gap-0.5">
                <span className="min-w-0 flex-auto [overflow-wrap:anywhere]">
                  {photo.label}
                </span>
                <SaveIcon photo={photo} onSave={onSave} />
              </span>
            </span>
          );
        })}
      </span>
      <KitPresence>
        {open ? (
          <Dialog
            key={opening}
            title={brand ? `${open.label} · ${brand}` : open.label}
            subtitle={metaLine(open) || undefined}
            width={560}
            closeLabel="Close photo"
            onClose={close}
            returnFocus={() => returnRef.current}
            footer={
              <>
                <Button variant="secondary" onClick={close}>
                  Close
                </Button>
                {onSave ? (
                  <Button icon="download" onClick={() => onSave(open)}>
                    Save photo
                  </Button>
                ) : (
                  (() => {
                    const safeHref = safeMediaSrc(open.src, {
                      allowData: false,
                    });
                    return safeHref ? (
                      <a
                        href={safeHref}
                        download={open.fileName ?? true}
                        className={buttonClasses("primary", "md")}
                      >
                        <FrameIcon name="download" size={16} />
                        Save photo
                      </a>
                    ) : null;
                  })()
                )}
              </>
            }
          >
            <div className="rounded-ggc-lg bg-ggc-subtle flex justify-center p-5">
              {(() => {
                const safeOpenSrc = safeMediaSrc(open.src);
                return safeOpenSrc ? (
                  // eslint-disable-next-line @next/next/no-img-element -- proof photos are signed upload URLs, not optimisable assets
                  <img
                    src={safeOpenSrc}
                    alt={`${open.label} photo`}
                    className="rounded-ggc-lg border-ggc-line block w-[300px] max-w-full border"
                  />
                ) : null;
              })()}
            </div>
          </Dialog>
        ) : null}
      </KitPresence>
    </>
  );
}
