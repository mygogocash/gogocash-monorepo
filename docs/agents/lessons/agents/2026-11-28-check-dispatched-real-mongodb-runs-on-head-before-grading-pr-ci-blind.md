# Check dispatched Real-MongoDB shard runs on the head before grading PR CI blind

- Lesson: Before filing a Low claiming PR CI cannot see the MongoDB leg, inspect the head's check runs for a dispatched `Real-MongoDB specs in shards` (`mongo-specs.yml`) run, and cite it as evidence on the head (noting it is `workflow_dispatch`-only, not a standing PR-CI pin).
- Why: On `#7093` at `867f13e`, 483 of 483 MongoDB spec files had already passed on the head via `workflow_dispatch` at 22:01 ICT.
- Source: #7093 (`notes/reviews/7093-867f13e.md`)
