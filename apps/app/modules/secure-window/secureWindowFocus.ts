import type { SecureWindowModule } from "./index";

export type SecureWindowCall = "enable" | "disable";

export type SecureWindowEngageDeps = {
  platformOS: string;
  loadModule: () => SecureWindowModule | null;
  reportFailure?: (error: unknown, call: SecureWindowCall) => void;
};

/**
 * Reference-counts protected screens. React Navigation can focus the next
 * protected screen before it blurs the previous one, so a plain
 * enable-on-focus / disable-on-blur pair would leave the new screen
 * unprotected. The window is enabled when the first protected screen gains
 * focus and disabled when the last one loses it.
 */
export function createSecureWindowController() {
  let focusedScreens = 0;
  let resolvedModule: SecureWindowModule | null | undefined;

  function call(
    module: SecureWindowModule,
    name: SecureWindowCall,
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

  return {
    /** Call on focus; the returned function is the blur cleanup. */
    engage(deps: SecureWindowEngageDeps): () => void {
      if (deps.platformOS !== "android") return () => undefined;
      if (resolvedModule === undefined) resolvedModule = deps.loadModule();
      const module = resolvedModule;
      if (!module) return () => undefined;

      focusedScreens += 1;
      if (focusedScreens === 1) call(module, "enable", deps);

      let released = false;
      return () => {
        if (released) return;
        released = true;
        focusedScreens -= 1;
        if (focusedScreens === 0) call(module, "disable", deps);
      };
    },
  };
}

export const secureWindowController = createSecureWindowController();
