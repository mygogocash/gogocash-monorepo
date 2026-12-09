# Call a model field directly in an adapter so the call-site scan counts it

- Lesson: In a `*.mongo.adapter.ts` method, guard an optional model with an `if (!this.fooModel) throw ...` and then call `this.fooModel.updateOne(...)` on the field itself. Do not route the call through a helper such as `need(this.fooModel, 'Foo').updateOne(...)`. Regenerate the call-site shards and check that the adapter's shard gains each moved call under its model.
- Why: The call-site scan (`npm run audit:call-sites`) resolves a call's model from the expression it is called on. A wrapper call hides the model, so the moved calls leave the source shards but never reach the adapter shard, and the shard diff no longer proves the move. In #6467 Part 6 the first scan credited the adapter with 4 of the moved calls instead of 7.
- Source: #6467 Part 6, PR B.
