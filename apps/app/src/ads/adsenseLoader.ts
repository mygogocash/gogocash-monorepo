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

/**
 * Whether the AdSense script is on the page. Once added it fetches and runs
 * whatever its load state, and removing the element does not stop it.
 */
export function isAdSenseScriptOnPage(
  doc: Pick<Document, "querySelector">,
): boolean {
  return doc.querySelector(`script[src="${ADSENSE_SCRIPT_SRC}"]`) !== null;
}

/** Adds the AdSense script once. Returns false when it was already on the page. */
export function injectAdSenseScript(doc: ScriptDocument): boolean {
  if (isAdSenseScriptOnPage(doc)) return false;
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

/**
 * Tab storage key: "1" while a reload for a withdrawal has been made and no
 * grant has followed it in this tab.
 */
export const ADSENSE_CONSENT_RELOAD_KEY = "gogocash.adsenseConsentReload";

export type AdConsentReloadHost = {
  document: Pick<Document, "querySelector">;
  location: Pick<Location, "reload">;
  sessionStorage?: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
};

/** The tab's storage, or null where reading it throws (blocked site data). */
function tabStorage(
  host: AdConsentReloadHost,
): Pick<Storage, "getItem" | "setItem" | "removeItem"> | null {
  try {
    return host.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/**
 * #5862 P-L8: withdrawing marketing consent cancels an AdSense start still
 * pending, but a script already on the page keeps running. On web, when the
 * consent goes from granted to withdrawn and the script is on the page, the
 * page reloads once; the withdrawn consent is stored, so the new page never
 * adds the script.
 *
 * Nothing reloads on native (no AdSense there), with no window, when the
 * script never loaded, or for any other change. Loop guard: one reload per
 * withdrawal, marked in tab storage before it reloads; a grant on a later
 * page clears the mark, so the next withdrawal reloads too. Without tab
 * storage the mark cannot be kept, so it does not reload at all.
 *
 * Returns true when it reloaded.
 */
export function reloadIfAdConsentWithdrawn(
  input: { platformOS: string; previous: boolean; current: boolean },
  host: AdConsentReloadHost | undefined,
): boolean {
  if (input.platformOS !== "web" || !host) return false;
  const storage = tabStorage(host);
  if (!input.previous && input.current) {
    try {
      storage?.removeItem(ADSENSE_CONSENT_RELOAD_KEY);
    } catch {
      // Nothing to clear when the tab's storage is blocked.
    }
    return false;
  }
  if (!input.previous || input.current) return false;
  if (!isAdSenseScriptOnPage(host.document)) return false;
  if (!storage) return false;
  try {
    if (storage.getItem(ADSENSE_CONSENT_RELOAD_KEY) === "1") return false;
    storage.setItem(ADSENSE_CONSENT_RELOAD_KEY, "1");
  } catch {
    return false;
  }
  host.location.reload();
  return true;
}
