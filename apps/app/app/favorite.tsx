import { Redirect } from "expo-router";

import { buildProtectedLoginRedirect } from "@mobile/auth/routeGuard";
import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerRouteState } from "@mobile/components/CustomerRouteState";
import { CustomerFavoriteBrandsScreen } from "@mobile/screens/CustomerFavoriteBrandsScreen";

export default function FavoriteRoute() {
  const { isAuthed, ready } = useAuthGuardSession();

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

  return <CustomerFavoriteBrandsScreen />;
}
