import { useRouter } from "expo-router";
import { useWindowDimensions } from "react-native";

import { CustomerAccountResourceState } from "@mobile/account/CustomerAccountResourceState";
import { useCustomerAccountResource } from "@mobile/account/customerAccountResource";
import { resolveMyOfferRows } from "@mobile/api/offersMapper";
import { AccountPageShell } from "@mobile/components/AccountPageShell";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useToast } from "@mobile/hooks/useToast";
import { useCopy } from "@mobile/i18n/useCopy";
import { copyToClipboard } from "@mobile/lib/clipboard";
import { playHaptic } from "@mobile/lib/hapticMoment";
import { goBackOr } from "@mobile/navigation/goBackOr";
import { OfferGuide } from "@mobile/screens/guide/offer/OfferGuide";
import { OFFER_GUIDE_COPY } from "@mobile/screens/guide/offer/offerGuideCopy";
import { MY_OFFER_FIXTURE_ROWS } from "@mobile/screens/guide/offer/offerGuideModel";

/**
 * My Offer (`/profile/offer`) — #3673 redesign. Guide kit presentation; demo
 * Agoda/Shopee rows only when account data source is fixtures. Live never falls
 * back to those hard-coded samples when the offers payload is not a list.
 */
export function CustomerProfileOffersScreen() {
  const tc = useCopy();
  const toast = useToast();
  const router = useRouter();
  const { width } = useWindowDimensions();
  const isDesktop = width >= mobileShellLayout.desktopBreakpoint;
  const offersResource = useCustomerAccountResource({
    fixtureData: MY_OFFER_FIXTURE_ROWS,
    resourceId: "offers",
  });
  const offerRows = resolveMyOfferRows({
    data: offersResource.data,
    fixtureRows: MY_OFFER_FIXTURE_ROWS,
    source: offersResource.source,
  });

  const handleCopyLink = (deeplink: string) => {
    void copyToClipboard(deeplink).then((copied) => {
      if (!copied) {
        return;
      }
      toast.show(tc("Copied to clipboard"));
      playHaptic("valueCopied");
    });
  };

  if (offersResource.status !== "ready") {
    return (
      <CustomerAccountResourceState
        emptyBody={tc(OFFER_GUIDE_COPY.emptyBody)}
        emptyTitle={tc(OFFER_GUIDE_COPY.emptyTitle)}
        resource={offersResource}
        resourceLabel="offers"
      />
    );
  }

  const guide = (
    <OfferGuide
      onBack={() => goBackOr(router, "/profile")}
      onCopyLink={handleCopyLink}
      rows={offerRows}
    />
  );

  // Desktop keeps the profile rail via AccountPageShell; phone is edge-to-edge
  // like Personal Information / Account Settings guide pages.
  if (isDesktop) {
    return (
      <AccountPageShell activeRouteId="profile" showTitle={false} title={tc(OFFER_GUIDE_COPY.title)}>
        {guide}
      </AccountPageShell>
    );
  }

  return guide;
}
