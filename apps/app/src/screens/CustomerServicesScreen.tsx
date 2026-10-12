import { View, useWindowDimensions } from "react-native";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { useRouter } from "expo-router";
import { isDesignMixOn } from "@mobile/design/designMix";
import { mobileShellLayout } from "@mobile/design/webDesignParity";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { useCustomerServices } from "@mobile/navigation/useCustomerServices";
import { ServicesGuideScreen } from "@mobile/screens/guide/services/ServicesGuideScreen";
import { CustomerServicesV2Screen } from "@mobile/screens/v2/services/CustomerServicesV2Screen";
import { HomeServiceLauncher } from "./home/HomeServiceLauncher";

/**
 * v2 (phone/tablet) gets the Gojek-pattern More page; legacy and desktop keep this one.
 * The design mix's phone page (guideServices) comes first.
 */
export function CustomerServicesScreen() {
  const { width } = useWindowDimensions();
  const variant = useCustomerShellVariant();
  if (width < mobileShellLayout.desktopBreakpoint && isDesignMixOn("guideServices")) return <ServicesGuideScreen />;
  return variant === "v2" ? (
    <CustomerServicesV2Screen />
  ) : (
    <LegacyCustomerServicesScreen />
  );
}

function LegacyCustomerServicesScreen() {
  const tc = useCopy();
  const router = useRouter();
  const services = useCustomerServices();
  return (
    <ProfileSubPageFrame
      activeRouteId="home"
      title={tc("All services")}
      onBackPress={() =>
        router.canGoBack() ? router.back() : router.replace("/")
      }
    >
      <View style={{ paddingVertical: 16 }}>
        <HomeServiceLauncher services={services} />
      </View>
    </ProfileSubPageFrame>
  );
}
