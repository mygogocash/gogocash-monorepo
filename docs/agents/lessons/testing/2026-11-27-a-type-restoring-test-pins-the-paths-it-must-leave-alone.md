# A type-restoring test pins the paths it must leave alone

- Lesson: When code turns some paths of a returned row back into ObjectIds, its test must also answer a String path that holds a hex id and assert that it, and every other path, comes back as answered (the same keys, each `toStrictEqual`). Read the id paths from the schema (`UserSchema.eachPath`, plus the Mixed id paths `audit/mixed-object-id-paths.ts` lists), so a path added later fails the test until the code restores it.
- Why: #6925's caller-id tests answered only the four ObjectId paths and checked the rest with `toMatchObject({ id_firebase })`. So adding `referred_by`, a String path that registration fills with the referrer's hex id, to the restore list passed every suite (O2) until the test answered it and pinned every other path (fix round 2, M5).
- Source: #6925
