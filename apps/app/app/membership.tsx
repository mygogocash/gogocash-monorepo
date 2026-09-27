import { MembershipV2Screen } from "@mobile/screens/v2/membership/MembershipV2Screen";

/*
 * One GoGoPass surface for every shell and platform: the v2 paywall and
 * manage view. The retired landing and branded checkout quoted hard-coded
 * prices and a "3 months free" offer; this screen prices from the store
 * offering only, so desktop and legacy mobile use it too.
 */
export default function MembershipRoute() {
  return <MembershipV2Screen />;
}
