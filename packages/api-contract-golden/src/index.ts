// The golden HTTP harness (W1 S2): record what the real Nest app answers,
// replay it against a Worker over the same documents. Replay side only; the
// recorder is src/record/ (bin/record.ts), which needs a local mongod.
export {
  assertRecordedFrom,
  GOLDEN_FIXTURE_SCHEMA,
  GoldenFixtureError,
  parseGoldenFixture,
  type GoldenAdminAuth,
  type GoldenBody,
  type GoldenExchange,
  type GoldenFixture,
  type GoldenHeaders,
  type GoldenRequest,
  type GoldenResponse,
  type GoldenScenario,
  type GoldenSuite,
  type GoldenSuiteRequest,
} from "./fixture.ts";
export { goldenHeaders, TRANSPORT_HEADERS } from "./headers.ts";
export { GOLDEN_REQUEST_BODY_MAX_BYTES, goldenRequestBodyBytes, normaliseGoldenRequestBody, type GoldenBodyPart, type GoldenRequestBody } from "./request-body.ts";
export { documentBytes } from "./document-bytes.ts";
export { loadScenario } from "./load.ts";
export { diffResponse, goldenBody, goldenRequest, goldenResponse } from "./replay.ts";
export { GOLDEN_ADMIN_SECRET, mintAdminToken } from "./tokens.ts";
