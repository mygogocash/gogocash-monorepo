# A command recording prints a pattern as empty braces and an ObjectId as bare text

- Lesson: When a spec records driver commands as JSON text, write each `RegExp` as `{ "$regex": source, "$flags": flags }` and each ObjectId as `{ "$oid": hex }` in the replacer, using the raw value (`this[key]`), not the one `JSON.stringify` has already turned into text. Read the first recording for `{}` where a pattern should be before trusting the set.
- Why: In #6401 Part 7 the first recording of the untagged-order report read `"aff_sub1": { "$not": {} }`, so a changed member-tag pattern would have replayed green, and an `_id: { $in: [...] }` stamp printed ObjectIds as hex text, so an adapter that sent text where the old service sent ObjectIds would have replayed green too. The contract's decoys killed both mutants, but the recording that claims "byte for byte" had to see them as well.
- Source: #6401 Part 7 (`apps/api/src/ops-alert/ops-alert-part7.commands.mongo.spec.ts`)
