import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerDiscoveryScreen } from "@mobile/screens/CustomerDiscoveryScreen";
import { CategoryIndexV2Screen } from "@mobile/screens/v2/category/CategoryIndexV2Screen";

export default function CategoryRoute() {
  const variant = useCustomerShellVariant();
  return variant === "v2" ? (
    <CategoryIndexV2Screen />
  ) : (
    <CustomerDiscoveryScreen routeId="category" />
  );
}
