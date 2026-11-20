import { Redirect } from "expo-router";

// GoGoSpend left the member app (#6834). Old links land on Profile, which is
// where a member with Spend access Off was sent before.
export default function SpendAllRedirect() {
  return <Redirect href="/profile" />;
}
