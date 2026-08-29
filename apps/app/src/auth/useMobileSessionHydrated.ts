import { useEffect, useState } from "react";

import {
  isMobileSessionSnapshotHydrated,
  subscribeMobileSessionSnapshotCache,
} from "@mobile/auth/mobileSessionSnapshotCache";

/**
 * True once the mobile session store has completed its first read.
 * Web is sync (localStorage), so this is true on the first paint.
 * Native starts false so catalog fetches cannot fall back to the picker
 * country while `useMobileSessionSnapshot` is still null.
 */
export function useMobileSessionHydrated(): boolean {
  const [hydrated, setHydrated] = useState(() => isMobileSessionSnapshotHydrated());

  useEffect(() => {
    setHydrated(isMobileSessionSnapshotHydrated());
    return subscribeMobileSessionSnapshotCache(() => {
      setHydrated(isMobileSessionSnapshotHydrated());
    });
  }, []);

  return hydrated;
}
