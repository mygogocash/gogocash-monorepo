# A stand-in collection must apply the schema's timestamps

- Lesson: When a port contract's fake leg runs the real Mongoose adapter over collection stand-ins, read the schema options first. With `timestamps: true`, Mongoose adds `$set: { updatedAt }` to every `findOneAndUpdate` and `updateOne` and stamps `createdAt` and `updatedAt` on `create`, so the stand-in must apply `$set` next to `$inc`, and the shared cases must assert the stamps and then drop them before comparing a row.
- Why: On #6405 Part 15b the member lock (`$inc` on `withdraw_lock_seq`, on `UserSchema`) and the release insert (`RewardKeyReleaseSchema`) both run on timestamped schemas. A stand-in that applies only `$inc` and compares whole rows agrees with itself but not with real MongoDB, so the two legs of one shared contract read different rows.
- Source: #6405 Part 15b
