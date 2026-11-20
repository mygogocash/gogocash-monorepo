# Make fake find/findOne refuse a second argument or pin exact call arguments in CI

- Lesson: Have fake models' `find` and `findOne` refuse a second argument, or assert each call's exact arguments with `toHaveBeenCalledWith` in a CI spec.
- Why: On #6820, mutants O2 and O3 (passing a projection as `find`'s second argument) passed the fake contract and were caught only by unit `toHaveBeenCalledWith` assertions and MongoDB.
- Source: #6820 (6820-292d307)
