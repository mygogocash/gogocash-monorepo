/**
 * AdSense Auto ads on web, started after the app is interactive (#3929).
 *
 * The script used to sit in public/index.html, where its 240 KB began at 0.25 s
 * and competed with the app bundle. Nothing in the app places an ad unit; Auto
 * ads chooses placements itself, so a late start loses no slot. Site ownership is
 * verified by the `google-adsense-account` meta tag that stays in index.html,
 * and public/ads.txt names the same publisher.
 */

export const ADSENSE_CLIENT_ID = "ca-pub-5764948750549562";
export const ADSENSE_SCRIPT_SRC = `https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${ADSENSE_CLIENT_ID}`;

/** How long an idle callback may be starved before the script starts anyway. */
export const ADSENSE_IDLE_CAP_MS = 4000;

type ScriptDocument = Pick<Document, "createElement" | "head" | "querySelector" | "readyState">;

export type AdSenseHost = {
  addEventListener(type: "load", listener: () => void, options: { once: true }): void;
  cancelIdleCallback?: (handle: number) => void;
  clearTimeout(handle: ReturnType<typeof setTimeout>): void;
  document: ScriptDocument;
  removeEventListener(type: "load", listener: () => void): void;
  requestIdleCallback?: (run: () => void, options: { timeout: number }) => number;
  setTimeout(run: () => void, ms: number): ReturnType<typeof setTimeout>;
};

/**
 * Whether AdSense may start (#5106, founder 1 Nov 2026): only on web, once the
 * app is ready, and only after the member grants marketing consent, the same
 * purpose that gates GA4 (`marketing_analytics`). Without it no ad script loads.
 */
export function shouldLoadAdSense(input: {
  platformOS: string;
  appReady: boolean;
  marketingConsent: boolean;
}): boolean {
  return input.platformOS === "web" && input.appReady && input.marketingConsent;
}

/** Adds the AdSense script once. Returns false when it was already on the page. */
export function injectAdSenseScript(doc: ScriptDocument): boolean {
  if (doc.querySelector(`script[src="${ADSENSE_SCRIPT_SRC}"]`)) return false;
  const script = doc.createElement("script");
  script.async = true;
  script.src = ADSENSE_SCRIPT_SRC;
  script.crossOrigin = "anonymous";
  doc.head.appendChild(script);
  return true;
}

/**
 * Starts AdSense once the page has loaded and the main thread is idle. Call it
 * when the app is ready; the returned function cancels a start still pending.
 */
export function loadAdSenseAfterLaunch(host: AdSenseHost): () => void {
  let cancelled = false;
  let cancelWait = () => {};

  const inject = () => {
    if (!cancelled) injectAdSenseScript(host.document);
  };

  const whenIdle = () => {
    if (typeof host.requestIdleCallback !== "function") {
      const handle = host.setTimeout(inject, 0);
      cancelWait = () => host.clearTimeout(handle);
      return;
    }
    let done = false;
    const fire = () => {
      if (done) return;
      done = true;
      inject();
    };
    const cap = host.setTimeout(fire, ADSENSE_IDLE_CAP_MS);
    const idle = host.requestIdleCallback(fire, { timeout: ADSENSE_IDLE_CAP_MS });
    cancelWait = () => {
      done = true;
      host.clearTimeout(cap);
      host.cancelIdleCallback?.(idle);
    };
  };

  if (host.document.readyState === "complete") {
    whenIdle();
  } else {
    host.addEventListener("load", whenIdle, { once: true });
    cancelWait = () => host.removeEventListener("load", whenIdle);
  }

  return () => {
    cancelled = true;
    cancelWait();
  };
}
