// The only options under which a transform may decode a source document
// (#3025, plan section 0.1).
//
// bson's defaults are lossy for a migration: promoteValues turns Int32, Double
// and Int64 into one JS number, so Int32 5 and Double 5.0 become the same
// value and an Int64 beyond 2^53 loses precision; promoteBuffers drops the
// binary subtype; and without bsonRegExp a pattern becomes a JS RegExp, which
// cannot hold every BSON flag. With these options every value keeps its BSON
// class. The startup self-test (./self-test.ts) proves that before any run.

export const READ_OPTIONS = Object.freeze({
  promoteValues: false,
  promoteLongs: false,
  promoteBuffers: false,
  bsonRegExp: true,
} as const);
