/** The parts of the router a back needs. */
type BackRouter = {
  back(): void;
  canGoBack(): boolean;
  replace(href: never): void;
};

/**
 * Back, the one way every page goes back (owner, 2026-10-18: "the same
 * animation like other click back from personal information"): the phone's
 * own back, the page sliding away to the right, when a page is behind it.
 * With none (a link or a notification opened the page), the fallback takes
 * this page's place instead of sliding in as a new one.
 */
export function goBackOr(router: BackRouter, fallback: string): void {
  if (router.canGoBack()) router.back();
  else router.replace(fallback as never);
}
