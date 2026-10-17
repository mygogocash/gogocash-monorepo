import { resolveMobileSessionAccountScope } from "@mobile/auth/session";
import { useMobileSessionHydrated } from "@mobile/auth/useMobileSessionHydrated";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";

import { isStorableAccountId } from "./deviceStore";

/**
 * Whose per-account device memory to read: the session's account scope (the
 * account id, or `jwt-sub:<subject>` without one) when it is safe to put in a
 * storage key, else `null`.
 *
 * `known` is false until the session store has completed its first read.
 * Native reads the session asynchronously, so a screen that acts before then
 * would read — and show — the signed-out default or another account's memory
 * first. Web reads synchronously and is known on the first paint.
 */
export function useStorageAccount(): {
  readonly accountId: string | null;
  readonly known: boolean;
} {
  const session = useMobileSessionSnapshot();
  const hydrated = useMobileSessionHydrated();
  const scope = resolveMobileSessionAccountScope(session);
  return {
    accountId: isStorableAccountId(scope) ? scope : null,
    known: hydrated || session !== null,
  };
}
