// Golden HTTP replay of GET /admin/floating-widget/{market} (W1 S2 op 9): what
// the real Nest app answered, booted locally against mongod 8.0.28 with a
// frozen clock (packages/api-contract-golden), replayed through createAdminApp
// with the op's own route over the same documents written the bridge's way,
// behind a bridge that applied a group just now. Every exchange must match
// status, headers (transport headers aside) and body bytes. Never edit a
// fixture: re-record it.
import { adminFloatingWidgetRoute } from "../src/w1/floating-widget.ts";
import sessions from "./golden/floating-widget-sessions.suite.ts";
import suite from "./golden/floating-widget.suite.ts";
import { describeGoldenReplay } from "./support/golden.ts";

describeGoldenReplay(
  [
    { suite, fixture: new URL("./golden/floating-widget.golden.json", import.meta.url) },
    { suite: sessions, fixture: new URL("./golden/floating-widget-sessions.golden.json", import.meta.url) },
  ],
  [adminFloatingWidgetRoute],
);
