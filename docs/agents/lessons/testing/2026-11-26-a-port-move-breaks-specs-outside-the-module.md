# A port move breaks specs outside the module that still construct the service

- Lesson: A port move changes the constructor of every moved service, so any spec outside the module that provides one of them as a class breaks at DI, and PR CI runs no recorded MongoDB spec. Before calling a move done, run `node scripts/ci/mongo-specs.mjs plan --mode affected --base origin/main` and replay every spec it lists.
- Why: Here the plan listed 12 specs. The one outside `src/partner`, `quest-outbox.recorded.mongo.spec.ts`, failed 14 of 14 because its test module never provided `PartnerPort`.
- Source: #6903 M1
