/**
 * Error code the error-words rules (#5710 E1) must leave alone: the shapes
 * most likely to be caught by a rule that is too broad. Not run by vitest.
 */
import {
  friendlyStatusMessage,
  getApiErrorMessage,
} from "@/lib/getApiErrorMessage";
import type { ReactNode } from "react";

import KitLine from "@/redesign/ui/ErrorLine";

const SEARCH_NOT_APPLIED = "The search was not applied.";

class SaveRefused extends Error {}

/** Comments are not copy: "Something went wrong" and "Network Error" here are fine. */
export function compares(error: unknown) {
  // A comparison reads the message to classify it; it never shows it.
  return error instanceof Error && error.message === SEARCH_NOT_APPLIED;
}

export function ownErrorClass(error: unknown) {
  return error instanceof SaveRefused
    ? error.message
    : getApiErrorMessage(error, "The terms could not be saved.");
}

export function serverWords(error: unknown) {
  return getApiErrorMessage(error, "Not done. Nothing was saved.");
}

export function namedNotError(errorCount: number, item: { message: string }) {
  return [String(errorCount), item.message, `${errorCount} errors`];
}

export function messageCompared(
  error: Error | null,
  setOpen: (open: boolean) => void,
) {
  setOpen(error?.message === SEARCH_NOT_APPLIED);
  return { message: error?.message.length };
}

export function OwnErrorInJsx({ error }: { error: SaveRefused }) {
  // guard-ok: raw-error-message SaveRefused carries this page's own copy
  return <p>{error.message}</p>;
}

export function namedStatuses(words: string, status: number) {
  // A status it names is never the generic line; a comparison shows nothing.
  return [
    friendlyStatusMessage(403),
    friendlyStatusMessage(429),
    words === friendlyStatusMessage(status),
  ];
}

export function KeptLine({ error }: { error: unknown }) {
  // The kit's line stays mounted and draws nothing for null.
  return <KitLine error={error} />;
}

/** Another component named ErrorLine, as the brands' alert line is: not the kit's. */
function ErrorLine({ children }: { children: ReactNode }) {
  return <p role="alert">{children}</p>;
}

export function BrandsAlertLine({ error }: { error: string | null }) {
  // Another component named ErrorLine (the brands' alert) is not the kit's.
  return error ? <ErrorLine>{error}</ErrorLine> : null;
}

export function suppressed(error: unknown) {
  // guard-ok: raw-error-message a local Error this page throws with copy
  return error instanceof Error ? error.message : "";
}
