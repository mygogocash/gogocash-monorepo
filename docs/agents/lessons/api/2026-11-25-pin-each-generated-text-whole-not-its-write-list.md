# Pin each generated text whole, not only its write list

- Lesson: A test that the write list holds the right paths, or that a text parses to its counts, does not pin the text. Pin each generated text whole against a fresh scan: rows and JSON byte for byte from data the spec builds itself, and a markdown page line for line with the renderer's prose restated in the spec. Then probe each text with mutants that drop one key, one section, one cell or one sentence; each must fail that text's own test.
- Why: Swap, blank and misplace mutants of the six `--totals` texts all failed named tests, yet four probes passed all 110 tests: the stage-1 totals JSON without `options`, the same with empty `definitions`, `call-sites.md` without its module table, and `stage-1-modules.md` without its per-model table.
- Source: #6982 (fix round 2 for the first pass's M1 and the re-check's O-3)
