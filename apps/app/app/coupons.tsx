import { CustomerDiscoveryScreen } from "@mobile/screens/CustomerDiscoveryScreen";
import { CustomerMenuScreen } from "@mobile/navigation/CustomerMenuScreen";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerDealsV2Screen } from "@mobile/screens/v2/deals/CustomerDealsV2Screen";

export default function CouponsRoute() {
  const variant = useCustomerShellVariant();
  return (
    <CustomerMenuScreen title="Promos">
      {variant === "v2" ? (
        <CustomerDealsV2Screen />
      ) : (
        <CustomerDiscoveryScreen routeId="coupons" />
      )}
    </CustomerMenuScreen>
  );
}
