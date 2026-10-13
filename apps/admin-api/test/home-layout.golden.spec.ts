// Golden HTTP replay of GET /admin/home-layout (W1 S2 op 1): what the real Nest
// app answered to the recorded scenarios (test/golden/home-layout*.suite.ts),
// replayed through createAdminApp with the op's own route over the same
// documents, written the bridge's way. Every exchange must match status,
// headers (transport headers aside) and body bytes. Never edit a fixture: re-record it.
import { adminHomeLayoutReadRoute } from "../src/w1/home-layout.ts";
import homeLayout from "./golden/home-layout.suite.ts";
import homeLayoutSessions from "./golden/home-layout-sessions.suite.ts";
import { describeGoldenReplay } from "./support/golden.ts";

describeGoldenReplay(
  [
    { suite: homeLayout, fixture: new URL("./golden/home-layout.golden.json", import.meta.url) },
    { suite: homeLayoutSessions, fixture: new URL("./golden/home-layout-sessions.golden.json", import.meta.url) },
  ],
  [adminHomeLayoutReadRoute],
);
