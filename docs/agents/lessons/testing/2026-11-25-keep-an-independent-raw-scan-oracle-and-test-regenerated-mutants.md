# Keep a raw-scan spec oracle and run builder mutants after regenerating data

- Lesson: Never call the summing or builder function under test on both sides of an assertion (`f(x) == f(x)`); keep an independent oracle built from a raw scan with its own reducer in the spec, and prove independence by running each builder mutant both on committed data and after regenerating data with the mutant.
- Why: Byte-for-byte checks on committed data catch everything, masking tautological assertions; on `#6982`, only re-running after regenerating with the six builder mutants showed which tests truly passed outside the builder.
- Source: #6982 (`notes/reviews/6982-7e09f1a-firstpass.md`, `notes/reviews/6982-7e09f1a.md`, `notes/reviews/6982-c3ec5f3.md`)
