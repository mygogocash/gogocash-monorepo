import { useLocalSearchParams } from "expo-router";

import { CustomerLegalDocumentScreen } from "@mobile/screens/CustomerLegalDocumentScreen";

export default function LegalDocumentRoute() {
  const params = useLocalSearchParams<{ slug?: string | string[] }>();
  const slug = typeof params.slug === "string" ? params.slug : "";
  return <CustomerLegalDocumentScreen slug={slug} />;
}
