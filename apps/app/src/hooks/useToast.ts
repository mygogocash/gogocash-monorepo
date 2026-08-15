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

// Options accepted by show(); kept open for Phase-B callers (e.g. a longer
// duration for error toasts) without churning the public surface.
export type ToastOptions = {
  /**
   * Override the auto-dismiss timeout in ms. Defaults to the variant's dwell:
   * TOAST_LONG_DURATION_MS for `error`, TOAST_DEFAULT_DURATION_MS otherwise.
   */
  readonly durationMs?: number;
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

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) {
    throw new Error("useToast must be used within <ToastProvider>");
  }
  return ctx;
}
