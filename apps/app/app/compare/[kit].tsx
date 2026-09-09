import { Redirect } from "expo-router";

/** Legacy GoGoCompare kit page — removed; keep URL soft-landing on home. */
export default function CompareKitRedirect() {
  return <Redirect href="/" />;
}
