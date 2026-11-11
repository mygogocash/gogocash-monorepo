"use client";

import { createContext } from "react";

/**
 * Where a ReportProblem drawn inside a live region says its outcome: an
 * element outside that region (#5710 E3 review round 1, L1). ToastStack gives
 * one to its toasts, which sit in its alert and status regions, and ErrorLine
 * to a wait line in its status region. Inside one, ReportProblem marks itself
 * `aria-live="off"`, so opening the panel, its caption and a 40-line report
 * are never read as part of the alert, and its "Copied." status goes to this
 * slot instead of nesting a status in the region.
 *
 * Null outside a live region. `slot` is null until the element is on the page.
 */
export const ReportOutcomeSlot = createContext<{
  slot: HTMLElement | null;
} | null>(null);
