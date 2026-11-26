# A push-restore sweep misses a setup composite

- Lesson: #7017's push-restore sweep accepts a restore in a workflow that no push starts; for such a workflow, only its closed list of restores fails. A call of the setup composite fails no #7017 test at all. A workflow that is started by dispatch and holds a credential therefore needs its own assertions: no composite, and exact `uses:` lists, as ci-reviewer.yml has.
- Why: A call of the setup composite fails no #7017 test, so a dispatch workflow that holds a credential needs its own assertions.
- Source: #7008 (`notes/reviews/7008-02597ef-delta.md`)
