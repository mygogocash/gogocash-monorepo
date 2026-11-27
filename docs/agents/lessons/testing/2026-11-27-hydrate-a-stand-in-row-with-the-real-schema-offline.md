# Hydrate a stand-in's rows with the real schema, offline

- Lesson: When an adapter answers a hydrated read's `toObject()`, its in-memory stand-in can answer `Model.hydrate(row)` from a model on `new mongoose.Mongoose()`, which needs no connection. It can likewise build creates with `new Model(fields)` plus `validate()`, and cast each `$set` value with `new Model({ [field]: value }).toObject()[field]`. The schema's own defaults (`role`, `session_version`), casts (a generation stored as text) and subdocument lists (`scope.regionIds: []`) then come from Mongoose itself, not from a hand-written copy that drifts from MongoDB (#6916, #6925 L3).
- Why: The admin accounts port answers rows exactly as main's hydrated reads produced them. With the real adapter over this stand-in, 56 contract tests pass in CI on the same values the replica set gives.
- Source: #7108
