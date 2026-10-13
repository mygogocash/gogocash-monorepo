import { landingRailsRoute, OFFERS_NOT_PORTED } from "../src/w1/landing-rails.ts";
import sessions from "./golden/landing-rails-sessions.suite.ts";
import suite from "./golden/landing-rails.suite.ts";
import { describeGoldenReplay } from "./support/golden.ts";

// Golden replay of GET /admin/landing-rails (W1 S2 op 17, lane 17a): what the
// real Nest app answered, recorded against mongod 8.0.28 with a frozen clock,
// replayed through the admin-api route over the same documents written the
// bridge's way. Every exchange must match status, headers (transport aside)
// and body bytes. Cases that read a found Offer are not in this lane: the
// pinned 503 (OFFERS_NOT_PORTED) answers those until lane 17b.
describeGoldenReplay(
  [
    { suite, fixture: new URL("./golden/landing-rails.golden.json", import.meta.url) },
    { suite: sessions, fixture: new URL("./golden/landing-rails-sessions.golden.json", import.meta.url) },
  ],
  [landingRailsRoute(OFFERS_NOT_PORTED)],
);
