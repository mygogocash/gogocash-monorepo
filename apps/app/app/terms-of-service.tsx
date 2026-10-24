import { CustomerTermsOfServiceScreen } from "@mobile/screens/CustomerTermsOfServiceScreen";
import { pageMetadata } from "@mobile/web/staticMetadata";

export const generateMetadata = () => pageMetadata("/terms-of-service");

export default function TermsOfServiceRoute() {
  return <CustomerTermsOfServiceScreen />;
}
