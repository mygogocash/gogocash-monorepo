# Pass explicit *.mongo.spec.ts file paths to test:mongo after running module unit tests

- Lesson: Because `npm test -w gogocash-api -- src/<module>` skips `*.mongo.spec.ts` suites and `npm run test:mongo` refuses a folder argument, list `git ls-files 'apps/api/src/<module>/*.mongo.spec.ts'` and pass explicit spec file paths to `test:mongo`.
- Why: Running only the unit filter skipped 14 MongoDB suites in `#6793`, while passing `src/support-inbox` directly to `test:mongo` in `#6804` was refused before running any test.
- Source: #6793 (6793-afb7418-firstpass), #6804 (6804-ef1ec6c)
