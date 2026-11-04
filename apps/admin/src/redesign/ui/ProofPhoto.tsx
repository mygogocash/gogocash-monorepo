"use client";

import { useEffect, useId, useRef, useState } from "react";

import type { DateInput } from "@/lib/dateFormat";

import { FrameIcon } from "../frame/frameIcons";
import { formatDateTimeLine } from "../format";
import Button, { buttonClasses, IconButton } from "./Button";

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
        <FrameIcon name="download" size={14} strokeWidth={2} />
      </button>
    );
  }
  return (
    <a
      href={photo.src}
      download={photo.fileName ?? true}
      aria-label={label}
      title={label}
      className={ICON_LINK}
    >
      <FrameIcon name="download" size={14} strokeWidth={2} />
    </a>
  );
}

/**
 * The ProofPhoto card: a 100 x 76 thumbnail per proof photo with its label and
 * a 24px save button; a thumbnail opens a viewer dialog with the title, who
 * uploaded it, when, and the file name. No photos reads "No proof attached".
 */
export default function ProofPhoto({ photos, brand, onSave }: Props) {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const open = photos.find((photo) => photo.key === openKey) ?? null;
  const titleId = useId();
  const metaId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const returnRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenKey(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open]);

  useEffect(() => {
    if (open === null) returnRef.current?.focus();
  }, [open]);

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
        {photos.map((photo) => (
          <span key={photo.key} className="flex w-[100px] flex-col gap-1">
            <button
              type="button"
              aria-label={`View ${lowerFirst(photo.label)} photo`}
              title={`View ${lowerFirst(photo.label)} photo`}
              onClick={(event) => {
                returnRef.current = event.currentTarget;
                setOpenKey(photo.key);
              }}
              className="rounded-ggc-md border-ggc-line bg-ggc-subtle focus-visible:outline-ggc-focus block h-[76px] w-[100px] cursor-zoom-in overflow-hidden border p-0 focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              {/* eslint-disable-next-line @next/next/no-img-element -- proof photos are signed upload URLs, not optimisable assets */}
              <img
                src={photo.src}
                alt=""
                className="h-full w-full object-cover object-top"
              />
            </button>
            <span className="text-ggc-caption text-ggc-ink-muted flex items-center gap-0.5">
              <span className="min-w-0 flex-auto [overflow-wrap:anywhere]">
                {photo.label}
              </span>
              <SaveIcon photo={photo} onSave={onSave} />
            </span>
          </span>
        ))}
      </span>
      {open ? (
        <div
          className="bg-ggc-ink/55 fixed inset-0 z-50 flex items-center justify-center p-4"
          onClick={(event) => {
            if (event.target === event.currentTarget) close();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            aria-describedby={metaId}
            className="rounded-ggc-2xl bg-ggc-surface shadow-ggc-dialog font-ggc flex w-full max-w-[560px] flex-col overflow-hidden"
          >
            <div className="border-ggc-line flex items-start gap-3 border-b px-4 py-3.5">
              <div className="flex min-w-0 flex-auto flex-col gap-0.5">
                <h2
                  id={titleId}
                  className="text-ggc-card-title text-ggc-ink m-0 font-bold"
                >
                  {brand ? `${open.label} · ${brand}` : open.label}
                </h2>
                <p
                  id={metaId}
                  className="text-ggc-caption text-ggc-ink-faint m-0 tabular-nums"
                >
                  {metaLine(open)}
                </p>
              </div>
              <IconButton
                ref={closeRef}
                label="Close photo"
                icon="close"
                onClick={close}
              />
            </div>
            <div className="bg-ggc-subtle flex justify-center p-5">
              {/* eslint-disable-next-line @next/next/no-img-element -- proof photos are signed upload URLs, not optimisable assets */}
              <img
                src={open.src}
                alt={`${open.label} photo`}
                className="rounded-ggc-lg border-ggc-line block w-[300px] max-w-full border"
              />
            </div>
            <div className="border-ggc-line flex justify-end gap-2 border-t px-4 py-3">
              <Button variant="secondary" onClick={close}>
                Close
              </Button>
              {onSave ? (
                <Button icon="download" onClick={() => onSave(open)}>
                  Save photo
                </Button>
              ) : (
                <a
                  href={open.src}
                  download={open.fileName ?? true}
                  className={buttonClasses("primary", "md")}
                >
                  <FrameIcon name="download" size={16} strokeWidth={2} />
                  Save photo
                </a>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
