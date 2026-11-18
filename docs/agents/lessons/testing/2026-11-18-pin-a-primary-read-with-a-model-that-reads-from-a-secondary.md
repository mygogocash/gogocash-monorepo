# Pin a primary read with a model that reads from a secondary

- Lesson: To show on the one-member test replica set that an adapter's read asks for the primary (`.read('primary')`), build the model on a cloned schema with `schema.set('read', 'secondary')` and a short `serverSelectionTimeoutMS`: the adapter's read answers, and a plain read of the same model fails server selection, which is the control. Do not set `readPreference: 'secondary'` on the connection: that connection never opens.
- Why: The command log cannot show it, because the driver sends no `$readPreference` for the primary. On #6462 Part 6 the mutant that drops the replay read's `.read('primary')` passed all 43 recordings and the store-neutral contract on both stores; only this test and a unit pin of the query chain killed it. Without either, production reads would quietly follow the connection's own preference.
- Source: #6462 Part 6 (`apps/api/src/policy/policy-media-write.port.contract.mongo.spec.ts`)
