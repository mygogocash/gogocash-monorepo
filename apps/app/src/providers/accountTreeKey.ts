import { useState } from "react";

import {
  resolveMobileSessionAccountScope,
  type MobileSession,
} from "@mobile/auth/session";

// Owner for a signed-in session no account id can be read from (fixture demo
// tokens). It still owns its tree, so signing out drops it.
const UNSCOPED_SESSION_OWNER = "unscoped-session";

type AccountTree = {
  /** Account the mounted tree belongs to; null for a signed-out tree. */
  readonly owner: string | null;
  readonly generation: number;
};

/**
 * Whose tree it is after the session names `scope`. A signed-out tree holds no
 * account data, so it adopts the first account in place: remounting the whole
 * app there is what froze the first sign-in on Android. Once a tree belongs to
 * an account, any other scope (another account, or signed out) starts a new
 * tree, so nothing one account left in screen state reaches the next (#1302).
 */
export function advanceAccountTree(
  tree: AccountTree,
  scope: string | null,
): AccountTree {
  if (scope === tree.owner) {
    return tree;
  }
  if (tree.owner === null) {
    return { owner: scope, generation: tree.generation };
  }
  return { owner: scope, generation: tree.generation + 1 };
}

/**
 * Key for the account-scoped subtree in AppProviders. Changing it remounts the
 * whole router tree, which is how one account's screen state is kept from
 * leaking into the next account on this device.
 */
export function useAccountTreeKey(sessionScope: string | null): string {
  const [tree, setTree] = useState<AccountTree>(() => ({
    owner: sessionScope,
    generation: 0,
  }));
  const next = advanceAccountTree(tree, sessionScope);
  if (next !== tree) {
    // Render-phase update of this hook's own state: React re-runs the render
    // with it before committing, so the old key never reaches the tree.
    setTree(next);
  }
  return `account-tree-${next.generation}`;
}

/** The account a session's tree belongs to; null when signed out. */
export function resolveAccountTreeOwner(
  session: MobileSession | null,
): string | null {
  const scope = resolveMobileSessionAccountScope(session);
  if (scope) {
    return scope;
  }
  return typeof session?.access_token === "string" && session.access_token.trim()
    ? UNSCOPED_SESSION_OWNER
    : null;
}

export function useAccountTreeKeyForSession(session: MobileSession | null): string {
  return useAccountTreeKey(resolveAccountTreeOwner(session));
}
