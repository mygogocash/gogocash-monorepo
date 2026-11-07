import { test as base } from "@playwright/test";

import type { HarnessTheme } from "./model";

/** Per-project options: each project is one width in one theme. */
export type WidthHarnessOptions = { theme: HarnessTheme };

export const test = base.extend<WidthHarnessOptions>({
  theme: ["light", { option: true }],
});
