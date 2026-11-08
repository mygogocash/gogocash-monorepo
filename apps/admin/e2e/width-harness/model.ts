/**
 * The width harness's shared shapes (#5705 S8), kept free of Playwright so the
 * config, the spec, the reporter and the vitest pins can all read them.
 */

export type HarnessTheme = "light" | "dark";

/**
 * The six widths, each at a typical height for that device. 360 is the
 * narrowest Android phone the admin is held to (#5707); 1920 is the wide
 * desktop the page container caps at (#5707 S14).
 */
export const WIDTH_HARNESS_VIEWPORTS = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
] as const;

export const WIDTH_HARNESS_THEMES: readonly HarnessTheme[] = ["light", "dark"];

/**
 * One Playwright project per width and theme (`360-light` … `1920-dark`). A
 * run that measured every page in all of them is a full baseline; anything
 * less is partial.
 */
export const WIDTH_HARNESS_PROJECTS: readonly string[] =
  WIDTH_HARNESS_VIEWPORTS.flatMap((viewport) =>
    WIDTH_HARNESS_THEMES.map((theme) => `${viewport.width}-${theme}`),
  );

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
  /** Every mock read that failed while the page was open (`GET /brand`). */
  mockErrors: string[];
  /** The route's declared mock gaps (`HarnessRoute.mockGaps`). */
  mockGaps: string[];
  /** The first line of each uncaught error the page threw. */
  pageErrors: string[];
};

export const FINDING_ATTACHMENT = "width-harness-finding";
