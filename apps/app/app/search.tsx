import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { CustomerSearchScreen } from "@mobile/screens/CustomerSearchScreen";
import { SearchV2Screen } from "@mobile/screens/v2/search/SearchV2Screen";

export default function SearchRoute() {
  // "legacy" at desktop widths, where CustomerSearchScreen redirects home with the query.
  const variant = useCustomerShellVariant();
  return variant === "v2" ? <SearchV2Screen /> : <CustomerSearchScreen />;
}
