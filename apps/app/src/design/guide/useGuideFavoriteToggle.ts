import { useCallback, useContext } from "react";

import { useFavoriteBrands } from "@mobile/account/FavoriteBrandsProvider";
import { ToastContext } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";

import { GUIDE_TOAST_COPY as COPY } from "./guideToastCopy";

/**
 * A guide heart tap (owner "go 1", 2026-10-16): the heart flips at once; once the
 * save is kept the pop-up says "Shop saved", and if the server refuses it says the
 * save failed (the heart has gone back). Taking a shop off the list stays quiet.
 */
export function useGuideFavoriteToggle(): (id: string, sourceSection: string) => void {
  const { toggleFavorite } = useFavoriteBrands();
  // Read like useDailyCheckin does: the app always has a ToastProvider, a bare render may not.
  const toast = useContext(ToastContext);
  const tc = useCopy();
  return useCallback(
    (id: string, sourceSection: string) => {
      void toggleFavorite(id, { sourceSection }).then((outcome) => {
        if (outcome === "added") toast?.show(tc(COPY.shopSaved));
        if (outcome === "failed") toast?.show(tc(COPY.saveFailed));
      });
    },
    [tc, toast, toggleFavorite],
  );
}
