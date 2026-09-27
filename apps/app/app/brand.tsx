import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerDiscoveryScreen } from "@mobile/screens/CustomerDiscoveryScreen";
import { ShopsExploreV2Screen } from "@mobile/screens/v2/shops/ShopsExploreV2Screen";

export default function BrandRoute() {
  const variant = useCustomerShellVariant();
  return variant === "v2" ? (
    <ShopsExploreV2Screen routeId="brand" />
  ) : (
    <CustomerDiscoveryScreen routeId="brand" />
  );
}
