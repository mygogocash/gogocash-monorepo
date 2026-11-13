# A replacement for an id must keep the shape its readers match on: prove it through the reader's own planner

- Lesson: Before pseudonymising an identifier that other code joins on, search for how the readers recognise it (a regex, a prefix allowlist, an index) and keep that shape in the replacement. Then run the reader's own pure function over a plain fixture and a replaced fixture, assert the same result, and add a control with the wrong shape to show the test can fail.
- Why: In #2229 the reward reconciler recognises a MyCashback id by `^[a-z]+\.\d+$` and a prefix allowlist, and its own comment records that 28,067 unrecognised rows once blocked every quest payout. A hex hash would have been a good hash in the wrong shape, so the keyed hash is `tmn.` and 32 digits. The planner's counts are identical for plain and hashed ids, and differ for a hex one.
- Source: #2229 (`mycashback-buyer-id-hash.spec.ts`)
