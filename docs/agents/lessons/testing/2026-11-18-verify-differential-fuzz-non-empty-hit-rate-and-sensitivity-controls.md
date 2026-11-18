# Verify a differential fuzz on standalone mongod with non-empty answer counts and sensitivity controls

- Lesson: When running a seeded differential fuzz on a private standalone `mongod` to prove an adapter rewrite or a result-equivalent mutant (comparing JSON row bytes, thrown error text, and `commandStarted` EJSON across odd BSON value shapes), count how many datasets return non-empty answers and include control mutants—including a DTO-only shape mutant—that must fail.
- Why: On `#6759` (20,256 shapes) and `#6770` (720 datasets in 20 s), differential fuzzing proved 0 differences while `$lt` and `$exists` controls differed, whereas on `#6783` the first 7,200-dataset fuzz returned mostly empty lists and let DTO mutant `E20` survive until a wide query raised non-empty answers to 80%.
- Source: #6759 ([6759-bc44f12]), #6770 ([6770-b04dc17]), #6783 ([6783-5d68e69])
