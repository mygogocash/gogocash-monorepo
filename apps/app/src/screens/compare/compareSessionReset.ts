import { useEffect, useRef } from "react";

import { resolveMobileSessionAccountScope } from "@mobile/auth/session";
import { useMobileSessionSnapshot } from "@mobile/auth/useMobileSessionSnapshot";
import { resetCompareKitReminders } from "@mobile/screens/compare/kitReminder";
import { resetCompareWinnerClicks } from "@mobile/screens/compare/kitShare";

export function applyCompareAccountScopeChange(
  previousScope: string | null | undefined,
  nextScope: string | null,
): { scope: string | null; reset: boolean } {
  if (previousScope === undefined) {
    return { scope: nextScope, reset: false };
  }
  if (previousScope === nextScope) {
    return { scope: nextScope, reset: false };
  }
  resetCompareWinnerClicks();
  resetCompareKitReminders();
  return { scope: nextScope, reset: true };
}

export function CompareSessionReset() {
  const session = useMobileSessionSnapshot();
  const previousScope = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    const next = resolveMobileSessionAccountScope(session);
    const applied = applyCompareAccountScopeChange(previousScope.current, next);
    previousScope.current = applied.scope;
  }, [session]);

  return null;
}
