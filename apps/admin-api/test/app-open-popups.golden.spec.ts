// Golden HTTP replay of GET /admin/app-open-popups (W1 S2 op 7): what the real
// Nest app answered, booted locally against mongod 8.0.28 with a frozen clock
// (packages/api-contract-golden), replayed through createAdminApp with this
// op's route over the same documents, written the bridge's way. Every exchange
// must match its status, headers (transport headers aside) and body bytes. A
// mismatch is a bug in the port: never edit a fixture, re-record it.
import { adminAppOpenPopupsRoute } from "../src/w1/app-open-popups.ts";
import sessions from "./golden/app-open-popups-sessions.suite.ts";
import suite from "./golden/app-open-popups.suite.ts";
import { describeGoldenReplay } from "./support/golden.ts";

describeGoldenReplay(
  [
    { suite, fixture: new URL("./golden/app-open-popups.golden.json", import.meta.url) },
    { suite: sessions, fixture: new URL("./golden/app-open-popups-sessions.golden.json", import.meta.url) },
  ],
  [adminAppOpenPopupsRoute],
);
