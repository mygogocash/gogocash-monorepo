import { test as base } from "@playwright/test";

export type HarnessTheme = "light" | "dark";

/** Per-project options: each project is one width in one theme. */
export type WidthHarnessOptions = { theme: HarnessTheme };

export const test = base.extend<WidthHarnessOptions>({
  theme: ["light", { option: true }],
});

/** What one test found, attached for the baseline reporter. */
export type HarnessFinding = {
  url: string;
  width: number;
  theme: HarnessTheme;
  overflow: number;
  culprits: string[];
  controlsOutside: string[];
  /** Null when the page has no side panel to try. */
  panel: null | {
    opened: boolean;
    focusMovedIn: boolean;
    controlsOutside: string[];
    closed: boolean;
    focusReturned: boolean;
    /** Why the panel check could not finish, in words. */
    problem?: string;
  };
};

export const FINDING_ATTACHMENT = "width-harness-finding";
