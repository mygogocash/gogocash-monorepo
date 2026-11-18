# Audit a recorded suite's uncovered branches with the Babel coverage provider before mutating

- Lesson: Before trusting a mutant sweep on a recorded suite, run the recorded spec in a `.git`-free clone with `--coverage --coverageProvider=babel` and `collectCoverageFrom` pointed at the module folders, list the never-taken branch arms inside functions that ran, and write a one-line mutant per uncovered arm; never treat a survivor on an unexecuted arm as an equivalent mutant.
- Why: On `#6764` a 55-mutant sweep still missed uncovered hold switches, a no-click lift, a no-rate approved order, and a v2 duplicate, while on `#6771` V8 coverage misplaced ternary arms onto the wrong line and hid implicit-else gaps that `--coverageProvider=babel` exposed.
- Source: #6764 ([6764-705dd34]), #6771 ([6771-bff972d])
