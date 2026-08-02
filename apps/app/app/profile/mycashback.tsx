import { Redirect } from "expo-router";

import { isMyCashbackLinkFlowAvailable } from "@mobile/account/myCashbackSurfaces";
import { getMobileEnv } from "@mobile/config/env";
import { CustomerMyCashbackSetupScreen } from "@mobile/screens/CustomerMyCashbackSetupScreen";

export default function ProfileMyCashbackSetupRoute() {
  if (!isMyCashbackLinkFlowAvailable(getMobileEnv().accountDataSource)) {
    return <Redirect href="/profile" />;
  }

  return <CustomerMyCashbackSetupScreen />;
}
