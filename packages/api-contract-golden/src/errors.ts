// The error every golden fixture refusal throws. Its own module, so the request
// body code (src/request-body.ts) and the fixture code can both import it without
// importing each other.
export class GoldenFixtureError extends Error {
  override readonly name = "GoldenFixtureError";
}
