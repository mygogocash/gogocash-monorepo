import type { HarnessTheme } from "./model";
import { WIDTH_HARNESS_THEMES, WIDTH_HARNESS_VIEWPORTS } from "./model";

/**
 * Playwright axe sweep (#5708 S19). WCAG 2.1 A and AA are these axe-core tags
 * together: `wcag21aa` does not include the 2.0 rules WCAG 2.1 still requires.
 * Best-practice rules are out of this pass. `color-contrast` is in, because
 * this run has real CSS; the vitest sweep cannot paint it (`AXE_NOT_JUDGED`).
 */
export const AXE_WCAG_21_A_AA_TAGS = [
  "wcag2a",
  "wcag2aa",
  "wcag21a",
  "wcag21aa",
] as const;

/** The width harness's 390 and 1280 viewports, in that order. */
export const AXE_VIEWPORTS = WIDTH_HARNESS_VIEWPORTS.filter(
  (viewport) => viewport.width === 390 || viewport.width === 1280,
);

/** One Playwright project per width and theme: `390-light` … `1280-dark`. */
export const AXE_PROJECTS: readonly string[] = AXE_VIEWPORTS.flatMap(
  (viewport) =>
    WIDTH_HARNESS_THEMES.map((theme) => `${viewport.width}-${theme}`),
);

export const AXE_ATTACHMENT = "axe-sweep";

const FAILING_IMPACTS = new Set(["serious", "critical"]);

export type AxeImpact = "serious" | "critical";

/** One rule that failed, with a CSS selector per node. No element HTML. */
export type AxeHit = {
  rule: string;
  impact: AxeImpact;
  selectors: string[];
};

export type AxeWhere = {
  url: string;
  width: number;
  theme: HarnessTheme;
};

/**
 * A violation the sweep still allows. `selectorIncludes` is matched against
 * each node's CSS selector, so one entry cannot cover a different node of the
 * same rule. `url`, `width` and `theme` narrow it further when set.
 */
export type AxeAllowEntry = {
  rule: string;
  url?: string;
  width?: 390 | 1280;
  theme?: HarnessTheme;
  selectorIncludes: string;
  reason: string;
  issue: number;
};

export type AxeRawNode = {
  target: readonly (string | readonly string[])[];
};

export type AxeRawViolation = {
  id: string;
  impact?: string | null;
  nodes: readonly AxeRawNode[];
};

/** What one route recorded, attached for the summary reporter. */
export type AxeSweepRow = AxeWhere & {
  hits: AxeHit[];
  unexplained: AxeHit[];
  allowedNodes: number;
};

function selectorOf(target: readonly (string | readonly string[])[]): string {
  return target
    .map((part) => (typeof part === "string" ? part : part.join(" ")))
    .join(" ");
}

/**
 * Serious and critical violations only, one hit per rule. Selectors are axe's
 * CSS targets. The element's HTML and failure text stay in the page.
 */
export function axeHitsFromRaw(
  violations: readonly AxeRawViolation[],
): AxeHit[] {
  const hits: AxeHit[] = [];
  for (const violation of violations) {
    if (!violation.impact || !FAILING_IMPACTS.has(violation.impact)) continue;
    const selectors = violation.nodes
      .map((node) => selectorOf(node.target))
      .filter((selector) => selector !== "");
    if (selectors.length === 0) continue;
    hits.push({
      rule: violation.id,
      impact: violation.impact as AxeImpact,
      selectors,
    });
  }
  return hits;
}

export function allowEntryCovers(
  entry: AxeAllowEntry,
  rule: string,
  selector: string,
  where: AxeWhere,
): boolean {
  if (entry.rule !== rule) return false;
  if (entry.url !== undefined && entry.url !== where.url) return false;
  if (entry.width !== undefined && entry.width !== where.width) return false;
  if (entry.theme !== undefined && entry.theme !== where.theme) return false;
  return selector.includes(entry.selectorIncludes);
}

export function splitAxeHits(
  hits: readonly AxeHit[],
  allowlist: readonly AxeAllowEntry[],
  where: AxeWhere,
): { unexplained: AxeHit[]; allowedNodes: number } {
  let allowedNodes = 0;
  const unexplained: AxeHit[] = [];
  for (const hit of hits) {
    const kept: string[] = [];
    for (const selector of hit.selectors) {
      const covered = allowlist.some((entry) =>
        allowEntryCovers(entry, hit.rule, selector, where),
      );
      if (covered) allowedNodes += 1;
      else kept.push(selector);
    }
    if (kept.length > 0) unexplained.push({ ...hit, selectors: kept });
  }
  return { unexplained, allowedNodes };
}

/** One line: width, theme, route, then each failing rule, its count and first selector. */
export function formatAxeSummary(
  where: AxeWhere,
  unexplained: readonly AxeHit[],
  allowedNodes: number,
): string {
  const head = `[axe] ${where.width} ${where.theme} ${where.url}`;
  if (unexplained.length === 0) {
    return allowedNodes > 0
      ? `${head} pass; allowed ${allowedNodes}`
      : `${head} pass`;
  }
  const parts = unexplained.map(
    (hit) => `${hit.rule} ×${hit.selectors.length} ${hit.selectors[0]}`,
  );
  return `${head} FAIL ${parts.join("; ")}`;
}

/** Entries that excused at least one node. */
export function usedAllowEntries(
  hits: readonly AxeHit[],
  allowlist: readonly AxeAllowEntry[],
  where: AxeWhere,
): AxeAllowEntry[] {
  return allowlist.filter((entry) =>
    hits.some((hit) =>
      hit.selectors.some((selector) =>
        allowEntryCovers(entry, hit.rule, selector, where),
      ),
    ),
  );
}
