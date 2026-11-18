# scripts/mongo-test-replset.mjs accepts only spec paths, so run full files or start a private mongod for -t

- Lesson: `npm run test:mongo` (`scripts/mongo-test-replset.mjs`) accepts spec file paths only and rejects Jest flags such as `-t` / `--testNamePattern`; run the full `*.mongo.spec.ts` file in mutant sweeps, or start a private `mongod` from the cached 8.3.7 binary, initiate the replica set, and invoke `node_modules/.bin/jest --runTestsByPath <spec> -t ...` with `QA_LOCAL_MONGO_URI` when a test requires `-t` or `.only`.
- Why: Passing `-t` to `test:mongo` caused the `#6702` mutant script to misread Mongo kills, and `#6785` needed `-t`, `.only`, and a custom boot budget that `mongo-test-replset.mjs` refuses.
- Source: #6702 ([6702-966efe8]), #6785 ([6785-5c3cc59])
