import { Redirect } from "expo-router";

/** Legacy GoGoCompare page — removed; keep URL soft-landing on home. */
export default function CompareRedirect() {
  return <Redirect href="/" />;
}
