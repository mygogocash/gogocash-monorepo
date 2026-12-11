import { createContext, useContext } from "react";

/**
 * Semantic tone of a toast.
 *
 * `neutral` is the historical look (the inverse ink pill) and stays the default,
 * so every existing caller keeps the pill it was designed against. The other
 * three pick a surface; see createToastStyles in Toast.tsx for which token each
 * one paints and why brand green is not among them.
 */
export type ToastVariant = "neutral" | "success" | "error" | "info";

/** A glyph drawn before a toast's words. See TOAST_ICONS in Toast.tsx. */
export type ToastIcon = "points" | "pending" | "info" | "alert";

// Options accepted by show(); kept open for Phase-B callers (e.g. a longer
// duration for error toasts) without churning the public surface.
export type ToastOptions = {
  /**
   * A second, lighter line under the message: what to do next, or why. A
   * toast with one is laid out left-aligned and dwells as long as an error.
   */
  readonly detail?: string;
  /**
   * Override the auto-dismiss timeout in ms. Defaults to the variant's dwell:
   * TOAST_LONG_DURATION_MS for `error` or a toast with a `detail`,
   * TOAST_DEFAULT_DURATION_MS otherwise.
   */
  readonly durationMs?: number;
  /** A glyph before the words; the toast is laid out left-aligned. */
  readonly icon?: ToastIcon;
  /** Semantic tone. Defaults to `neutral`. */
  readonly variant?: ToastVariant;
};

export type ToastContextValue = {
  /** Show a transient toast. Auto-dismisses after opts.durationMs (default ~2.5s). */
  readonly show: (message: string, opts?: ToastOptions) => void;
};

// The context object lives here (not in Toast.tsx) so the provider can import it
// without the hook importing the provider — avoids a circular module dependency.
export const ToastContext = createContext<ToastContextValue | null>(null);

/** The pop-up on screen right now. */
export type ShownToast = {
  readonly detail?: string;
  readonly icon?: ToastIcon;
  // Monotonic id so re-showing the same message restarts the timer/animation.
  readonly id: number;
  readonly message: string;
  readonly variant: ToastVariant;
};

/**
 * An open guide sheet draws the pop-up on itself, 12 above its top edge (owner,
 * 2026-10-16): a sheet is a modal, so the page-level pop-up would sit behind it.
 * The sheet holds the pop-up while it is open; the last sheet opened wins.
 */
export type ToastSheetHost = {
  readonly claim: (key: symbol) => () => void;
  readonly dismiss: () => void;
  readonly holder: symbol | null;
  readonly toast: ShownToast | null;
};

export const ToastSheetContext = createContext<ToastSheetHost | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within <ToastProvider>");
  }
  return ctx;
}
