// Golden replay of GET /admin/auth-provider-availability (W1 S2 op 5): what the real Nest app
// answered, replayed through the Worker's own route over the same documents (README §7.1). Every
// exchange must match status, headers (transport headers aside) and body bytes. Never edit a fixture:
// re-record it.
import { adminAuthProviderAvailabilityReadRoute } from "../src/w1/auth-provider-availability.ts";
import sessions from "./golden/auth-provider-availability-sessions.suite.ts";
import suite from "./golden/auth-provider-availability.suite.ts";
import { describeGoldenReplay } from "./support/golden.ts";

describeGoldenReplay(
  [
    { suite, fixture: new URL("./golden/auth-provider-availability.golden.json", import.meta.url) },
    { suite: sessions, fixture: new URL("./golden/auth-provider-availability-sessions.golden.json", import.meta.url) },
  ],
  [adminAuthProviderAvailabilityReadRoute],
);
