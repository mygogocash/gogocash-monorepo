/**
 * The width harness's in-page measurements (#5705 S8). Each function is handed
 * to `page.evaluate`, so it runs in the browser and must not reach anything
 * outside its own body: no imports, no shared helpers, no closures.
 */

/** One measured problem, in words a reader can find on the page. */
export type WidthProblem = { what: string; left: number; right: number };

export type PageWidth = {
  /** `document.documentElement.scrollWidth - window.innerWidth`. */
  overflow: number;
  /** The first elements that stick out past the right edge, outermost first. */
  culprits: WidthProblem[];
};

/**
 * How far the page scrolls sideways, and which elements push it: the first
 * element on each branch whose right edge passes the viewport, not counting
 * anything inside a box that scrolls sideways on its own.
 */
export function measurePageWidth(): PageWidth {
  const viewport = window.innerWidth;
  const overflow = document.documentElement.scrollWidth - viewport;
  const culprits: WidthProblem[] = [];
  if (overflow > 1) {
    const describe = (el: Element): string => {
      const id = el.id ? `#${el.id}` : "";
      const label = (el.getAttribute("aria-label") ?? "").trim();
      const text = label || (el.textContent ?? "").replace(/\s+/g, " ").trim();
      return `${el.tagName.toLowerCase()}${id} "${text.slice(0, 48)}"`;
    };
    const scrollsSideways = (el: Element): boolean => {
      const style = getComputedStyle(el);
      return (
        (style.overflowX === "auto" || style.overflowX === "scroll") &&
        el.scrollWidth > el.clientWidth + 1
      );
    };
    const walk = (el: Element): void => {
      for (const child of Array.from(el.children)) {
        if (culprits.length >= 5) return;
        const rect = child.getBoundingClientRect();
        if (rect.width > 0 && rect.right > viewport + 1) {
          culprits.push({
            what: describe(child),
            left: Math.round(rect.left),
            right: Math.round(rect.right),
          });
          continue;
        }
        if (!scrollsSideways(child)) walk(child);
      }
    };
    walk(document.body);
  }
  return { overflow, culprits };
}

/**
 * Every visible control under `scope` (the whole page when null) that sits
 * partly outside the viewport sideways. A control inside a box that scrolls
 * sideways counts as reachable when that box itself is inside the viewport,
 * because the box can scroll it into view. The page scrolls up and down, so
 * only the left and right edges are checked. A control the keyboard cannot
 * reach (`inert`), or one too small to see (the 1px screen-reader-only
 * pattern), is left out.
 */
export function controlsOutsideViewport(scope: string | null): WidthProblem[] {
  const CONTROLS = [
    "a[href]",
    "button",
    'input:not([type="hidden"])',
    "select",
    "textarea",
    "summary",
    '[role="button"]',
    '[role="link"]',
    '[role="tab"]',
    '[role="checkbox"]',
    '[role="radio"]',
    '[role="switch"]',
    '[role="menuitem"]',
    '[role="combobox"]',
    '[tabindex]:not([tabindex="-1"])',
  ].join(", ");
  const viewport = window.innerWidth;
  const root = scope ? document.querySelector(scope) : document.body;
  if (!root) return [];

  const scrollsSideways = (el: Element): boolean => {
    const style = getComputedStyle(el);
    return (
      (style.overflowX === "auto" || style.overflowX === "scroll") &&
      el.scrollWidth > el.clientWidth + 1
    );
  };
  const name = (el: Element): string => {
    const label = (el.getAttribute("aria-label") ?? "").trim();
    const text = label || (el.textContent ?? "").replace(/\s+/g, " ").trim();
    const role = el.getAttribute("role") ?? el.tagName.toLowerCase();
    return `${role} "${(text || el.getAttribute("name") || "").slice(0, 48)}"`;
  };

  const problems: WidthProblem[] = [];
  for (const el of Array.from(root.querySelectorAll(CONTROLS))) {
    if (
      !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
    ) {
      continue;
    }
    if (el.closest("[inert]")) continue;
    const own = el.getBoundingClientRect();
    if (own.width < 2 || own.height < 2) continue;
    // The box that has to be on screen: the control, or the outermost box
    // that scrolls it sideways.
    let left = own.left;
    let right = own.right;
    for (
      let parent = el.parentElement;
      parent && parent !== document.body && parent !== document.documentElement;
      parent = parent.parentElement
    ) {
      if (!scrollsSideways(parent)) continue;
      const box = parent.getBoundingClientRect();
      left = box.left;
      right = box.right;
    }
    if (left < -1 || right > viewport + 1) {
      problems.push({
        what: name(el),
        left: Math.round(left),
        right: Math.round(right),
      });
    }
  }
  return problems;
}

/**
 * Phone touch targets on a page's stacked cards (#5707 S12 follow-up): every
 * copy button, every select and every control in an "Actions for" group is at
 * least 44px each way, and nothing in an action group that is not a button or
 * a link (a status pill such as Roles' "Built in") grows to fill the line.
 * Hidden or inert controls are left out; a control under a closed More
 * details has no box and is skipped with them. `list` is the one card list
 * to measure (`locator.evaluate` hands it in); with none, every card list on
 * the page.
 */
export function measureCardTargets(list?: Element | null): WidthProblem[] {
  const MIN = 44;
  const problems: WidthProblem[] = [];
  const name = (el: Element): string => {
    const label = (el.getAttribute("aria-label") ?? "").trim();
    const text = label || (el.textContent ?? "").replace(/\s+/g, " ").trim();
    return `${el.tagName.toLowerCase()} "${text.slice(0, 48)}"`;
  };
  const cards = list
    ? Array.from(list.querySelectorAll(":scope > li[data-row-key]"))
    : Array.from(document.querySelectorAll("ul > li[data-row-key]"));
  for (const card of cards) {
    const targets = Array.from(
      card.querySelectorAll(
        'button[aria-label^="Copy"], select, [role="group"][aria-label^="Actions for"] :is(a[href], button, select)',
      ),
    );
    for (const el of targets) {
      if (
        !el.checkVisibility({ opacityProperty: true, visibilityProperty: true })
      ) {
        continue;
      }
      if (el.closest("[inert]")) continue;
      const box = el.getBoundingClientRect();
      if (box.width < 2 || box.height < 2) continue;
      if (box.height < MIN - 0.5 || box.width < MIN - 0.5) {
        problems.push({
          what: `${name(el)} is ${Math.round(box.width)} by ${Math.round(box.height)}px, under ${MIN}`,
          left: Math.round(box.left),
          right: Math.round(box.right),
        });
      }
    }
    for (const group of Array.from(
      card.querySelectorAll('[role="group"][aria-label^="Actions for"]'),
    )) {
      for (const child of Array.from(group.children)) {
        if (child.matches("a[href], button")) continue;
        if (getComputedStyle(child).flexGrow !== "0") {
          const box = child.getBoundingClientRect();
          problems.push({
            what: `${name(child)} in an action group grows to fill the line`,
            left: Math.round(box.left),
            right: Math.round(box.right),
          });
        }
      }
    }
  }
  return problems;
}
