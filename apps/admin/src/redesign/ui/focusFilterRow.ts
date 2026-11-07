/**
 * Clear filters goes with the empty state it sits in, so focus would drop to
 * `<body>` (checklist item 8, #5812 review L2). It moves to the list's search
 * box: the first control of the nearest `role="search"` around the button.
 * A list filtered by frames alone (Flash sale, Stuck links) has no search
 * row, so focus goes to its nearest frame toggle (`aria-pressed`) instead.
 * Both are looked for inside `<main>` only, which stays drawn while the list
 * reloads. With neither, focus stays where it was.
 *
 * Call it from the Clear filters press, with the pressed button, right after
 * the filters are reset (StateBlock does; so do the brand pages' own
 * empty boxes).
 */
const FILTER_CONTROLS = [
  '[role="search"] input:not([disabled]), [role="search"] select:not([disabled])',
  "button[aria-pressed]:not([disabled])",
] as const;

export function focusFilterRow(button: HTMLElement): void {
  const stop = button.closest("main");
  for (const selector of FILTER_CONTROLS) {
    for (
      let node: HTMLElement | null = button.parentElement;
      node;
      node = node === stop ? null : node.parentElement
    ) {
      const control = node.querySelector<HTMLElement>(selector);
      if (control) {
        control.focus();
        return;
      }
    }
  }
}
