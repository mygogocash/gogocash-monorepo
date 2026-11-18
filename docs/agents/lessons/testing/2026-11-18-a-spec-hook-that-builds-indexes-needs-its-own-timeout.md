# A spec hook that builds indexes needs its own timeout

- Lesson: A `beforeAll` that awaits index builds (for example `createIndexes()` over every model) should pass its own timeout: Jest's default for a hook is 5 s, and those builds queue behind any other DDL on the same mongod.
- Why: In one two-worker replay of the 31 app-booting recorded specs on a busy machine (other agents' suites running), the hook at `policy.recorded.mongo.spec.ts:167` timed out after 5 s and failed all 57 tests. The spec passes alone in 5 s and passed twice next to three 100-model boots, so what failed it was machine load. `useRecordedApp`'s own hooks now carry a budget and a name; spec-level hooks do not.
- Source: #6769
