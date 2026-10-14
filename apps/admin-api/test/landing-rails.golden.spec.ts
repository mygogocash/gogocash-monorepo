import { landingRailsRoute, OFFER_JSON } from "../src/w1/landing-rails.ts";
import offers from "./golden/landing-rails-offers.suite.ts";
import sessions from "./golden/landing-rails-sessions.suite.ts";
import suite from "./golden/landing-rails.suite.ts";
import { describeGoldenReplay } from "./support/golden.ts";

// Golden replay of GET /admin/landing-rails (W1 S2 op 17, lanes 17a and 17b):
// what the real Nest app answered, recorded against mongod 8.0.28 with a
// frozen clock, replayed through the admin-api route over the same documents
// written the bridge's way. Every exchange must match status, headers
// (transport aside) and body bytes. The offers suite (W1 S2b) holds rails
// that name offers that exist: Nest prints them as hydrated Mongoose
// documents, and the Worker's serializer must print the same bytes.
describeGoldenReplay(
  [
    { suite, fixture: new URL("./golden/landing-rails.golden.json", import.meta.url) },
    { suite: sessions, fixture: new URL("./golden/landing-rails-sessions.golden.json", import.meta.url) },
    { suite: offers, fixture: new URL("./golden/landing-rails-offers.golden.json", import.meta.url) },
  ],
  [landingRailsRoute(OFFER_JSON)],
);
