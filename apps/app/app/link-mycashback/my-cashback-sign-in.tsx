import { Redirect } from "expo-router";

import { isMyCashbackLinkFlowAvailable } from "@mobile/account/myCashbackSurfaces";
import { getMobileEnv } from "@mobile/config/env";
import { CustomerMyCashbackSignInScreen } from "@mobile/screens/CustomerMyCashbackSignInScreen";

export default function LinkMycashbackSignInRoute() {
  if (!isMyCashbackLinkFlowAvailable(getMobileEnv().accountDataSource)) {
    return <Redirect href="/" />;
  }

  return <CustomerMyCashbackSignInScreen />;
}
