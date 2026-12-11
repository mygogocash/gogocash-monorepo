"use client";
import React, { useRef, useEffect, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { twMerge } from "tailwind-merge";
import { ADMIN_CONTENT_OVERLAY_CLASS } from "@/lib/adminResponsive";
import { shouldLightDismissDialog } from "@/lib/dialogLightDismiss";
import {
  classicSkinScope,
  isClassicSkinOn,
  SKIN_MODAL,
} from "@/redesign/classicSkin";

const subscribeNoop = () => () => {};
const clientSnapshot = () => true;
const serverSnapshot = () => false;

interface ModalProps {
  isOpen: boolean;
  onClose: () => void;
  className?: string;
  children: React.ReactNode;
  showCloseButton?: boolean; // New prop to control close button visibility
  isFullscreen?: boolean; // Default to false for backwards compatibility
  /**
   * Fill the admin content area instead of the viewport: under the header,
   * beside the menu bar, above the phone dock. A long editor opened as a
   * full-screen sheet hides every other route while it is open (owner, 2026-09-05).
   */
  fillsContentArea?: boolean;
  /** Id of the visible heading that names the dialog (aria-labelledby). */
  labelledBy?: string;
}

function CloseButton({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      onClick={onClose}
      aria-label="Close"
      className={
        isClassicSkinOn()
          ? SKIN_MODAL.close
          : "absolute top-3 right-3 z-999 flex h-9.5 w-9.5 items-center justify-center rounded-full bg-gray-100 text-gray-600 transition-colors duration-200 ease-out hover:bg-gray-200 hover:text-gray-700 active:scale-95 sm:top-6 sm:right-6 sm:h-11 sm:w-11 dark:bg-white/[0.02] dark:text-gray-400 dark:hover:bg-gray-700 dark:hover:text-white"
      }
    >
      <svg
        width="24"
        height="24"
        viewBox="0 0 24 24"
        fill="none"
        xmlns="http://www.w3.org/2000/svg"
        aria-hidden="true"
      >
        <path
          fillRule="evenodd"
          clipRule="evenodd"
          d="M6.04289 16.5413C5.65237 16.9318 5.65237 17.565 6.04289 17.9555C6.43342 18.346 7.06658 18.346 7.45711 17.9555L11.9987 13.4139L16.5408 17.956C16.9313 18.3466 17.5645 18.3466 17.955 17.956C18.3455 17.5655 18.3455 16.9323 17.955 16.5418L13.4129 11.9997L17.955 7.4576C18.3455 7.06707 18.3455 6.43391 17.955 6.04338C17.5645 5.65286 16.9313 5.65286 16.5408 6.04338L11.9987 10.5855L7.45711 6.0439C7.06658 5.65338 6.43342 5.65338 6.04289 6.0439C5.65237 6.43442 5.65237 7.06759 6.04289 7.45811L10.5845 11.9997L6.04289 16.5413Z"
          fill="currentColor"
        />
      </svg>
    </button>
  );
}

export const Modal: React.FC<ModalProps> = ({
  isOpen,
  onClose,
  children,
  className,
  showCloseButton = true, // Default to true for backwards compatibility
  isFullscreen = false,
  fillsContentArea = false,
  labelledBy,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const mounted = useSyncExternalStore(
    subscribeNoop,
    clientSnapshot,
    serverSnapshot,
  );

  const useNativeDialog = isOpen && !fillsContentArea && !isFullscreen;

  useEffect(() => {
    if (!useNativeDialog) return;
    const node = dialogRef.current;
    if (!node) return;
    if (typeof node.showModal === "function" && !node.open) {
      node.showModal();
    }
    const onNativeClose = () => {
      onClose();
    };
    node.addEventListener("close", onNativeClose);
    return () => {
      node.removeEventListener("close", onNativeClose);
    };
  }, [useNativeDialog, onClose]);

  useEffect(() => {
    if (useNativeDialog) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener("keydown", handleEscape);
    }

    return () => {
      document.removeEventListener("keydown", handleEscape);
    };
  }, [isOpen, onClose, useNativeDialog]);

  useEffect(() => {
    // A content-area panel leaves the menu bar and header on screen, so the
    // page behind it must stay usable rather than frozen.
    if (isOpen && !fillsContentArea) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "unset";
    }

    return () => {
      document.body.style.overflow = "unset";
    };
  }, [isOpen, fillsContentArea]);

  if (!isOpen) return null;

  const fillsViewport = isFullscreen && !fillsContentArea;

  // Native-dialog branch: centering comes from `m-auto` alone. Fixed
  // mx-*/my-* gutters must NOT sit beside it — they override the auto inline
  // margins and pin the card to the left instead of centring it. The viewport
  // gutter rides on the WIDTH, not on a max-width: a caller's own `max-w-*`
  // replaced a `max-w-[calc(100vw-2rem)]` cap, so a `max-w-sm` modal touched
  // both edges of a phone screen. No position class either: an open modal
  // dialog is `position: fixed` by the UA stylesheet, and `relative` turned it
  // into `absolute`, centred on the document instead of the viewport.
  const contentClasses = fillsContentArea
    ? "relative z-[1] flex min-h-0 w-full flex-1 flex-col overflow-clip rounded-none bg-white dark:bg-gray-900"
    : fillsViewport
      ? "fixed inset-0 z-[100001] flex h-screen min-h-screen w-full flex-col overflow-clip rounded-none bg-white dark:bg-gray-900"
      : "admin-native-dialog z-[1000] m-auto w-[calc(100%-2rem)] max-w-2xl max-h-[calc(100vh-2rem)] overflow-y-auto rounded-3xl bg-white dark:bg-gray-900";

  // Caller classes win over the defaults they conflict with. Plain
  // concatenation left that to stylesheet order. tailwind-merge only treats
  // classes with the same variant as a conflict, so the default cap is an
  // unprefixed `max-w-2xl`: as `sm:max-w-2xl` it survived the merge and beat
  // every caller's plain `max-w-*` from 640px up.
  // The classic skin swaps in the kit dialog's surface; a caller still wins.
  const dialogClasses = twMerge(
    contentClasses,
    isClassicSkinOn() && SKIN_MODAL.box,
    className,
  );

  // Through dialog.close() when native, so the browser hands focus back to
  // the control that opened the dialog; the "close" listener calls onClose.
  const requestClose = () => {
    const node = dialogRef.current;
    if (useNativeDialog && node?.open) {
      node.close();
    } else {
      onClose();
    }
  };

  const wrapperClasses = fillsContentArea
    ? `modal ${ADMIN_CONTENT_OVERLAY_CLASS} z-40 flex min-h-0 items-stretch justify-center overflow-clip p-0`
    : fillsViewport
      ? "modal fixed inset-0 z-[100000] flex min-h-screen w-full items-stretch justify-center overflow-clip p-0"
      : "modal fixed inset-0 z-[999] flex min-h-full items-center justify-center overflow-y-auto p-4 sm:p-6";

  const body = (
    <>
      {showCloseButton && <CloseButton onClose={requestClose} />}
      <div
        className={
          isFullscreen || fillsContentArea
            ? "flex min-h-0 min-w-0 flex-1 flex-col overflow-clip"
            : "min-w-0"
        }
      >
        {children}
      </div>
    </>
  );

  // The portal leaves the frame's content area, so each root carries the
  // classic skin's scope itself (src/redesign/classicSkin.ts).
  const modalTree = useNativeDialog ? (
    <dialog
      ref={dialogRef}
      closedby="any"
      {...classicSkinScope()}
      className={dialogClasses}
      role="dialog"
      aria-modal="true"
      aria-labelledby={labelledBy}
      onClick={(event) => {
        if (
          shouldLightDismissDialog(
            event.currentTarget,
            event,
            event.target === event.currentTarget,
          )
        ) {
          event.currentTarget.close();
        }
      }}
    >
      {body}
    </dialog>
  ) : (
    <div {...classicSkinScope()} className={wrapperClasses}>
      {!isFullscreen && !fillsContentArea && (
        <div
          className="fixed inset-0 z-[999] h-full w-full bg-black/30 backdrop-blur-sm"
          onClick={onClose}
          aria-hidden
        />
      )}
      <div
        className={dialogClasses}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={labelledBy}
      >
        {body}
      </div>
    </div>
  );

  // Always portal to <body> on the client. The overlay is `position: fixed`, but
  // an ancestor transform (e.g. the page-transition wrapper's identity matrix)
  // would otherwise become its containing block — pinning the modal to the page
  // box instead of the viewport, which clips tall modals and breaks scrolling.
  // Returning null on the server avoids an SSR/hydration mismatch.
  if (!mounted) {
    return null;
  }

  return createPortal(modalTree, document.body);
};
