# A fake model takes its fences and validators from the real schema

- Lesson: When an in-memory model stands in for a schema with `autoIndex: false`, build its unique fences from `schema.indexes()` (unique and partial filter included) and hold them only after the adapter's `createIndexes()` call, and check every `create(doc)` with `new Model(doc).validate()` on an unconnected `new mongoose.Mongoose()` instance. Then mutants that skip the index build, drop a required field or send an enum value the schema refuses fail in CI as they do on a replica set, without hand-copied rules that can drift from the schema.
- Why: In #6405 Part 3 the run journal's fences (unique request id, unique `lock_key` while `running`, unique preview token) and the preview's required `expires_at` exist only in the schema. A fake with its own copies would pass a mutant that builds one collection's indexes or leaves a field out, while MongoDB refuses it.
- Source: #6405 Part 3
