import { CustomerDiscoveryScreen } from "@mobile/screens/CustomerDiscoveryScreen";
import { pageMetadata } from "@mobile/web/staticMetadata";

export const generateMetadata = () => pageMetadata("/category");

export default function CategoryRoute() {
  return <CustomerDiscoveryScreen routeId="category" />;
}
