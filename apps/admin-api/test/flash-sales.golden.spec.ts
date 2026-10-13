import { adminFlashSalesListRoute } from "../src/w1/flash-sales.ts";
import flashSales from "./golden/flash-sales.suite.ts";
import { describeGoldenReplay } from "./support/golden.ts";

// Golden HTTP replay of GET /admin/flash-sales (W1 S2 op 11): what the real Nest app answered,
// booted locally against mongod 8.0.28 with a frozen clock (packages/api-contract-golden), replayed
// through createAdminApp with this op's route over the same documents, written the bridge's way.
// Every exchange must match status, headers (transport headers aside) and body bytes. Never edit
// the fixture: re-record it from the suite.
describeGoldenReplay([{ suite: flashSales, fixture: new URL("./golden/flash-sales.golden.json", import.meta.url) }], [adminFlashSalesListRoute]);
