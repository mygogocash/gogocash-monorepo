// Golden replay of GET /admin/countries (W1 S2 op 15): what the real Nest app
// answered (countries.golden.json, countries-sessions.golden.json), replayed
// through createAdminApp with the op's own route over the same documents
// written the bridge's way. Every exchange must match status, headers
// (transport headers aside) and body bytes. Never edit a fixture: re-record it.
import { adminCountriesRoute } from "../src/w1/countries.ts";
import suite from "./golden/countries.suite.ts";
import sessions from "./golden/countries-sessions.suite.ts";
import { describeGoldenReplay } from "./support/golden.ts";

describeGoldenReplay(
  [
    { suite, fixture: new URL("./golden/countries.golden.json", import.meta.url) },
    { suite: sessions, fixture: new URL("./golden/countries-sessions.golden.json", import.meta.url) },
  ],
  [adminCountriesRoute],
);
