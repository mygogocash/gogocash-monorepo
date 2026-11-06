/**
 * Error code the error-words rules (#5710 E1) must leave alone: the shapes
 * most likely to be caught by a rule that is too broad. Not run by vitest.
 */
import { getApiErrorMessage } from "@/lib/getApiErrorMessage";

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

export function suppressed(error: unknown) {
  // guard-ok: raw-error-message a local Error this page throws with copy
  return error instanceof Error ? error.message : "";
}
