# A wire test records every option and the whole filter or pipeline

- Lesson: when a spec pins what an adapter sends to MongoDB, record every field of the command except what the driver adds (`lsid`, `$clusterTime`, `$db`, `$readPreference`, `readConcern`), and the whole filter or pipeline as `EJSON.stringify` text, not the stage names or a few picked options. Do the same on the fake leg: have the fake keep every argument after the first and compare it with what main sends (none). Pin a schema-added option too (here the withdrawal model's hidden fields reach the wire as a `projection`).
- Why: #6405 Part 24 kept only the command name, `limit`, `maxTimeMS` and the first key of each aggregate stage, so an added `allowDiskUse`, `sort` or `projection`, or a reordered key inside `$lookup`, passed while the test title claimed main's exact call shape.
- Source: #6405 Part 24, PR B, fix round 1 (`withdraw-read.port.contract.mongo.spec.ts`, `withdraw-read.port.contract.fake.spec.ts`).
