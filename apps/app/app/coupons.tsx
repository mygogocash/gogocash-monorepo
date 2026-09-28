import { useAuthGuardSession } from "@mobile/auth/useAuthGuardSession";
import { CustomerDiscoveryScreen } from "@mobile/screens/CustomerDiscoveryScreen";
import { CustomerMenuScreen } from "@mobile/navigation/CustomerMenuScreen";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import {
  CustomerActivityV2Screen,
  messageModuleRouteTitle,
} from "@mobile/screens/v2/activity/CustomerActivityV2Screen";

/*
 * v2: the Message module on its Promos tab (owner 2026-09-28; Promos left the
 * bar). Public, like the legacy directory: a guest, or anyone before the
 * session is ready, gets the Promos list alone, titled Promos; a member gets
 * the module's tabs. The title is the v2 first-paint skeleton's, named the way
 * the page will be; legacy renders its content directly.
 */
export default function CouponsRoute() {
  const variant = useCustomerShellVariant();
  const { isAuthed, ready } = useAuthGuardSession();
  return (
    <CustomerMenuScreen title={ready && isAuthed ? messageModuleRouteTitle() : "Promos"}>
      {variant === "v2" ? (
        <CustomerActivityV2Screen host="coupons" />
      ) : (
        <CustomerDiscoveryScreen routeId="coupons" />
      )}
    </CustomerMenuScreen>
  );
}
