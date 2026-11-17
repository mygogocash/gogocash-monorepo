# Run Postgres adapter specs merged with main when based before #6629

- Lesson: Run a Postgres adapter PR's `test:pg` specs on a tree merged with `main` whenever the PR is based before `#6629`.
- Why: On `#6621` round 2, the older base's helper dropped error `severity`, so a real `40001` arrived as code `40001` and the PR's tests never exercised the `P2010` path produced by `main`'s helper and pool.
- Source: #6621 round 2, #6629
