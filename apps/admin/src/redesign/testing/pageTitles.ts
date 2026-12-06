import { TITLE_SUFFIX } from "../frame/documentTitle";
import { frameSectionsByAnyPath } from "../frame/frameNav";

/**
 * #5705 P1-8 and P2-12, judged on a rendered page: the browser tab's title is
 * '<the H1> | GoGoCash Admin' (with ' · <record>' between when the page names
 * a record), and a page the menu lists is headed with the menu's own label.
 */

/**
 * Pages whose board names them in longer words than the menu's short label.
 * Each is the one exception to "the heading is the menu's label"; the
 * heading, the tab title and the route's metadata all use the board's words.
 */
export const HEADING_OVERRIDES: Readonly<Record<string, string>> = {
  "/reward": "Rewards and compensation",
  "/catalog/orders": "Store orders",
  // No board: the classic page and its route metadata already say "Unclaimed orders".
  "/conversion/unclaimed": "Unclaimed orders",
};

/** The menu item whose address is exactly this one, if any. */
function menuLabelAt(address: string): string | null {
  const [pathname, query = ""] = address.split("?");
  const present = new URLSearchParams(query);
  for (const section of frameSectionsByAnyPath()) {
    for (const group of section.groups) {
      for (const item of group.items) {
        const [itemPath, itemQuery = ""] = item.path.split("?");
        if (itemPath !== pathname) continue;
        const want = [...new URLSearchParams(itemQuery)];
        const same =
          want.length === [...present].length &&
          want.every(([k, v]) => present.get(k) === v);
        if (same) return item.label;
      }
    }
  }
  return null;
}

/** What is wrong with the page's title and heading; empty when it is right. */
export function titleFindings(address: string, doc: Document): string[] {
  const heading = (doc.querySelector("h1")?.textContent ?? "").trim();
  const title = doc.title;
  const lines: string[] = [];
  if (!heading) return ["no heading to judge the title against"];
  if (!title.endsWith(` | ${TITLE_SUFFIX}`)) {
    lines.push(`title "${title}" does not end with " | ${TITLE_SUFFIX}"`);
  }
  const lead = title.slice(0, title.length - ` | ${TITLE_SUFFIX}`.length);
  if (lead !== heading && !lead.startsWith(`${heading} · `)) {
    lines.push(`title "${title}" does not start with the heading "${heading}"`);
  }
  const [pathname] = address.split("?");
  const label = HEADING_OVERRIDES[pathname] ?? menuLabelAt(address);
  if (label !== null && label !== heading) {
    lines.push(`heading "${heading}" differs from the menu label "${label}"`);
  }
  return lines;
}
