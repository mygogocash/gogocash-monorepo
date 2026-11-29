# Poll Join the shards after bin/wait-ci prints GREEN when real-MongoDB evidence is needed

- Lesson: When a merge re-check requires real-MongoDB evidence on the merged head, wait in a bounded loop over `commits/<sha>/check-runs?filter=latest` for `Join the shards` and read its summary and plan mode after `bin/wait-ci` prints `GREEN`.
- Why: `bin/wait-ci` prints `GREEN` as soon as `CI / CI gate` and `DevSecOps / Release readiness` pass, while non-gating `Real-MongoDB specs in shards` (`mongo-specs.yml`) may still be running (`#7093` at `428493a` passed `488/488` three minutes after `GREEN`).
- Source: #7093 (`notes/reviews/7093-428493a.md`)
