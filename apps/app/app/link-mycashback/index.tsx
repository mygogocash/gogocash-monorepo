import { Redirect } from "expo-router";

import { isMyCashbackLinkFlowAvailable } from "@mobile/account/myCashbackSurfaces";
import { getMobileEnv } from "@mobile/config/env";
import { CustomerLinkCashbackScreen } from "@mobile/screens/CustomerLinkCashbackScreen";

export default function LinkMycashbackRoute() {
  if (!isMyCashbackLinkFlowAvailable(getMobileEnv().accountDataSource)) {
    return <Redirect href="/" />;
  }

  return <CustomerLinkCashbackScreen mode="link" />;
}
