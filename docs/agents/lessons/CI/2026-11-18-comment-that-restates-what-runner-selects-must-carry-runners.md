# A comment that restates what a runner selects must carry the runner's own qualifier

- Lesson: A comment that restates what a runner selects must carry the runner's own qualifier: findMongoSpecs scans src only for *.mongo.spec.ts and *.mongo.integration.spec.ts, so nine src specs that read MONGO_URI are not in the nightly.
- Why: #6724's new header said "those under src and test that read MONGO_TEST_URI, QA_LOCAL_MONGO_URI or MONGO_URI".
- Source: #6724 ([6724-6caf8b0])
