import { Redirect } from "expo-router";

/** Soft redirect for inbound links; nginx also 301s on web. */
export default function PrivacyPolicyRedirect() {
  return <Redirect href="/privacy-notice" />;
}
