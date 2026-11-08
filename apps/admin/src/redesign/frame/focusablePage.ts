/**
 * The frame's `main` holds every page, so it is where focus waits when the
 * control that had it goes away and nothing closer can take it: a link in a
 * sheet that was followed (review L2 of #5707), a toast or an error line
 * that closed while focus was on one of its buttons (#5710 round 3), or a
 * press on Skip to content (#5705 S6). It is
 * focusable for that one move only, so a later press on the page never lands
 * on the whole panel.
 */
export function focusablePage(main: HTMLElement | null): HTMLElement | null {
  if (!main) return null;
  main.tabIndex = -1;
  main.addEventListener("blur", () => main.removeAttribute("tabindex"), {
    once: true,
  });
  return main;
}
