import { Redirect } from "expo-router";

import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerFavoriteBrandsScreen } from "@mobile/screens/CustomerFavoriteBrandsScreen";
import { FavoritesV2Screen } from "@mobile/screens/v2/favorite/FavoritesV2Screen";

export default function FavoriteRoute() {
  const { isAuthed, ready } = useAuthGuardSession();
  const variant = useCustomerShellVariant();

  // Keep `/favorite` in the root stack (not Stack.Protected) so a bottom-nav
  // tap during native hydrate can land here and self-guard into
  // `/login?callbackUrl=/favorite` — same contract as `/wallet`.
  if (!ready) {
    return <CustomerRouteState testID="favorite-loading" variant="loading" />;
  }

  if (!isAuthed) {
    return (
      <Redirect
        href={(buildProtectedLoginRedirect("/favorite") ?? "/login") as never}
      />
    );
  }

  // The guard above covers both shells; the variant only picks the page.
  return variant === "v2" ? <FavoritesV2Screen /> : <CustomerFavoriteBrandsScreen />;
}
