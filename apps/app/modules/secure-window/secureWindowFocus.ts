import type { SecureWindowModule, SecureWindowSubscription } from "./index";

export type SecureWindowCall = "enable" | "disable" | "subscribe";

/**
 * Shortest gap between two obscured-touch notices. The native bridge throttles
 * the event to the same window; this keeps the screen from repeating itself if
 * a bridge ever sends more.
 */
export const OBSCURED_TOUCH_NOTICE_INTERVAL_MS = 3_000;

export type SecureWindowEngageDeps = {
  platformOS: string;
  loadModule: () => SecureWindowModule | null;
  reportFailure?: (error: unknown, call: SecureWindowCall) => void;
  /**
   * Explain a touch the protected window dropped because another app's window
   * covered it. Only the most recently focused protected screen is told, at
   * most once per OBSCURED_TOUCH_NOTICE_INTERVAL_MS.
   */
  onObscuredTouch?: () => void;
};

export type SecureWindowControllerOptions = {
  /** Clock for the notice throttle. Defaults to Date.now. */
  now?: () => number;
};

type Engagement = { notify?: () => void };

/**
 * Reference-counts protected screens. React Navigation can focus the next
 * protected screen before it blurs the previous one, so a plain
 * enable-on-focus / disable-on-blur pair would leave the new screen
 * unprotected. The window is enabled when the first protected screen gains
 * focus and disabled when the last one loses it. The obscured-touch listener
 * follows the same lifetime, so nothing is shown once the last screen blurs.
 */
export function createSecureWindowController(
  options: SecureWindowControllerOptions = {},
) {
  const now = options.now ?? Date.now;
  let focusedScreens = 0;
  let resolvedModule: SecureWindowModule | null | undefined;
  // Focus order, newest last: the newest is the screen the member is looking at.
  const engagements: Engagement[] = [];
  let subscription: SecureWindowSubscription | null = null;
  let lastNoticeAt: number | null = null;

  function call(
    module: SecureWindowModule,
    name: "enable" | "disable",
    deps: SecureWindowEngageDeps,
  ) {
    let pending: Promise<void>;
    try {
      pending = module[name]();
    } catch (error) {
      pending = Promise.reject(error);
    }
    // Best effort: a protection that fails to apply must not break the money
    // or sign-in flow, but it is reported so it does not fail silently.
    void pending.catch((error: unknown) => deps.reportFailure?.(error, name));
  }

  function handleObscuredTouch() {
    const notify = engagements[engagements.length - 1]?.notify;
    if (!notify) return;
    const at = now();
    if (lastNoticeAt !== null) {
      const elapsed = at - lastNoticeAt;
      // A negative gap means the wall clock went backwards; do not let that
      // silence the notice until the clock catches up.
      if (elapsed >= 0 && elapsed < OBSCURED_TOUCH_NOTICE_INTERVAL_MS) return;
    }
    lastNoticeAt = at;
    notify();
  }

  function subscribe(module: SecureWindowModule, deps: SecureWindowEngageDeps) {
    if (typeof module.addListener !== "function") return;
    try {
      subscription = module.addListener("onObscuredTouch", handleObscuredTouch);
    } catch (error) {
      // The protection still applies; only the explanation is lost.
      deps.reportFailure?.(error, "subscribe");
    }
  }

  function unsubscribe() {
    subscription?.remove();
    subscription = null;
    lastNoticeAt = null;
  }

  return {
    /** Call on focus; the returned function is the blur cleanup. */
    engage(deps: SecureWindowEngageDeps): () => void {
      if (deps.platformOS !== "android") return () => undefined;
      if (resolvedModule === undefined) resolvedModule = deps.loadModule();
      const module = resolvedModule;
      if (!module) return () => undefined;

      const engagement: Engagement = { notify: deps.onObscuredTouch };
      engagements.push(engagement);
      focusedScreens += 1;
      if (focusedScreens === 1) {
        call(module, "enable", deps);
        subscribe(module, deps);
      }

      let released = false;
      return () => {
        if (released) return;
        released = true;
        const index = engagements.indexOf(engagement);
        if (index !== -1) engagements.splice(index, 1);
        focusedScreens -= 1;
        if (focusedScreens === 0) {
          unsubscribe();
          call(module, "disable", deps);
        }
      };
    },
  };
}

export const secureWindowController = createSecureWindowController();
