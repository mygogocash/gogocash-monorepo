# Switching a Mixed id path to ObjectId turns on every filter that never matched

- Lesson: Before you switch a `@Prop` id path from the bson `Types.ObjectId` (Mixed under @nestjs/mongoose 12) to `MongooseSchema.Types.ObjectId`, list every filter that passes it a string id and every `$in: [id, id.toHexString()]`. Each string filter starts to match when the path casts, and each `$in` loses its string arm. Merge only after `npm run audit:mixed-object-id-strings` shows 0 string and 0 other values, run from a commit that still lists the path.
- Why: On `memberships`, the GoGoPass withdraw waiver, rating boost, Quest bonus and RevenueCat refresh scan compared `tier_id` with the configured id string and matched no row. The switch turns all four on at deploy, and the tier-in-use count stops counting a row that stores its tier id as text.
- Source: #2867 (memberships slice)
