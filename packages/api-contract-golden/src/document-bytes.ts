// The BSON bytes of one canonical EJSON document. The recorder needs only this,
// so it lives apart from load.ts, which pulls in the sync bridge and the data
// model at import time.
import { BSON } from "mongodb";

/** The BSON bytes of one canonical EJSON document, as the recorder inserted them. */
export function documentBytes(document: unknown): Uint8Array {
  return BSON.serialize(BSON.EJSON.deserialize(document as Record<string, unknown>, { relaxed: false }));
}
