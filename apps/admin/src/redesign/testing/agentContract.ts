import { queryAllByRole } from "@testing-library/react";
import axe from "axe-core";

/**
 * The agent contract (#5708, S19): what a browser AI agent, a screen reader
 * and a keyboard user need from every admin redesign page. The accessibility
 * tree is the agent API, so each rule is read from that tree, the way an agent
 * reads the page, not from class names.
 *
 * - exactly one `h1`: the page says what it is, once;
 * - exactly one `main` landmark: the agent finds the page's own content;
 * - every control named: a button, link, field or toggle with no accessible
 *   name cannot be asked for by name, so an agent cannot use it;
 * - no positive `tabindex`: the keyboard order follows the page, as drawn.
 *
 * Elements hidden from the accessibility tree (`aria-hidden`, `hidden`,
 * `display: none`) are not part of the contract, as for an agent.
 */

/** The roles an agent operates by name. */
const CONTROL_ROLES: ReadonlySet<string> = new Set([
  "button",
  "checkbox",
  "combobox",
  "link",
  "listbox",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "option",
  "radio",
  "searchbox",
  "slider",
  "spinbutton",
  "switch",
  "tab",
  "textbox",
]);

/** A short, stable description of an element for a failure message. */
function describe(element: Element): string {
  const html = element.outerHTML.replace(/\s+/g, " ");
  return html.length > 160 ? `${html.slice(0, 160)}…` : html;
}

/**
 * The contract's own four rules over `root` (the page's `document.body`).
 * Returns one line per breach; an empty list means the page keeps the
 * contract.
 */
export function agentContractFindings(root: HTMLElement): string[] {
  const findings: string[] = [];

  const h1s = queryAllByRole(root, "heading", { level: 1 });
  if (h1s.length !== 1) {
    findings.push(
      `one-h1: expected exactly one h1, found ${h1s.length}${
        h1s.length > 1
          ? ` (${h1s.map((h) => JSON.stringify(h.textContent?.trim())).join(", ")})`
          : ""
      }`,
    );
  }

  const mains = queryAllByRole(root, "main");
  if (mains.length !== 1) {
    findings.push(
      `one-main: expected exactly one main landmark, found ${mains.length}`,
    );
  }

  // One query per role: a role given as a function becomes an invalid CSS
  // selector inside Testing Library, which happy-dom rejects.
  for (const role of CONTROL_ROLES) {
    const unnamed = queryAllByRole(root, role, {
      name: (name) => name.trim() === "",
    });
    for (const element of unnamed) {
      findings.push(
        `named-controls: ${role} has no accessible name: ${describe(element)}`,
      );
    }
  }

  for (const element of Array.from(root.querySelectorAll("[tabindex]"))) {
    const value = Number(element.getAttribute("tabindex"));
    if (Number.isFinite(value) && value > 0) {
      findings.push(
        `no-positive-tabindex: tabindex="${element.getAttribute("tabindex")}" on ${describe(element)}`,
      );
    }
  }

  return findings;
}

/**
 * The axe-core rules that are part of the agent contract: names, roles, ARIA,
 * the main landmark, the h1 and focus order. A page never breaks one of these,
 * with no exceptions; every other axe rule the sweep runs may carry a known,
 * listed gap (`agentContract.sweep.test.tsx`).
 */
export const AXE_CONTRACT_RULES: ReadonlySet<string> = new Set([
  "aria-allowed-attr",
  "aria-command-name",
  "aria-conditional-attr",
  "aria-deprecated-role",
  "aria-dialog-name",
  "aria-hidden-body",
  "aria-hidden-focus",
  "aria-input-field-name",
  "aria-meter-name",
  "aria-progressbar-name",
  "aria-prohibited-attr",
  "aria-required-attr",
  "aria-required-children",
  "aria-required-parent",
  "aria-roles",
  "aria-toggle-field-name",
  "aria-tooltip-name",
  "aria-treeitem-name",
  "aria-valid-attr",
  "aria-valid-attr-value",
  "button-name",
  "duplicate-id-aria",
  "empty-heading",
  "form-field-multiple-labels",
  "frame-title",
  "image-alt",
  "input-button-name",
  "input-image-alt",
  "label",
  "landmark-no-duplicate-main",
  "landmark-one-main",
  "link-name",
  "nested-interactive",
  "page-has-heading-one",
  "presentation-role-conflict",
  "role-img-alt",
  "select-name",
  "summary-name",
  "svg-img-alt",
  "tabindex",
]);

/**
 * Default axe rules the sweep switches off, each because a test DOM cannot
 * judge it; everything else axe runs by default is checked on every page.
 */
export const AXE_NOT_JUDGED: Readonly<Record<string, string>> = {
  "color-contrast":
    "needs painted colours; a DOM without the stylesheet has none, so the Playwright pass at real widths owns it",
  "document-title":
    "the root layout's <title>, which a test DOM does not render; no page sets its own",
  "html-has-lang":
    'the root layout\'s <html lang="en">, which a test DOM does not render',
};

/**
 * One axe rule a page breaks, with each element that breaks it.
 * `needsReview` marks a contract rule axe could not settle ("incomplete").
 */
export type AxeViolation = {
  rule: string;
  nodes: string[];
  needsReview?: true;
};

function nodeLines(result: axe.Result): string[] {
  return result.nodes.map((node) => node.html.replace(/\s+/g, " "));
}

/**
 * Runs axe-core's default rules over the whole document, less
 * `AXE_NOT_JUDGED`. An empty list means axe found nothing.
 *
 * A contract rule has no exceptions, so an element axe cannot settle under
 * one (an `incomplete` result, such as an `aria-label` on a div with no role)
 * counts as a breach too, marked `needsReview`. Unsettled results under any
 * other rule are left to the Playwright pass, as axe leaves them to a person.
 */
export async function axeViolations(
  document: Document,
): Promise<AxeViolation[]> {
  const results = await axe.run(document, {
    resultTypes: ["violations", "incomplete"],
    rules: Object.fromEntries(
      Object.keys(AXE_NOT_JUDGED).map((rule) => [rule, { enabled: false }]),
    ),
  });
  return [
    ...results.violations.map((violation) => ({
      rule: violation.id,
      nodes: nodeLines(violation),
    })),
    ...results.incomplete
      .filter((result) => AXE_CONTRACT_RULES.has(result.id))
      .map((result) => ({
        rule: result.id,
        nodes: nodeLines(result),
        needsReview: true as const,
      })),
  ];
}
