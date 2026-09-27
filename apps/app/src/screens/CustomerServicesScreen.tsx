import { View } from "react-native";
import { ProfileSubPageFrame } from "@mobile/components/ProfileSubPageFrame";
import { useRouter } from "expo-router";
import { useCopy } from "@mobile/i18n/useCopy";
import { useCustomerShellVariant } from "@mobile/navigation/CustomerShellProvider";
import { useCustomerServices } from "@mobile/navigation/useCustomerServices";
import { CustomerServicesV2Screen } from "@mobile/screens/v2/services/CustomerServicesV2Screen";
import { HomeServiceLauncher } from "./home/HomeServiceLauncher";

/** v2 (phone/tablet) gets the Gojek-pattern More page; legacy and desktop keep this one. */
export function CustomerServicesScreen() {
  const variant = useCustomerShellVariant();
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
