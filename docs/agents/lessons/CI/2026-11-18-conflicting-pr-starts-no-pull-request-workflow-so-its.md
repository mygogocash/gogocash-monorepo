# A conflicting PR starts no pull_request workflow, so its head has no check run and no status

- Lesson: A conflicting PR starts no pull_request workflow, so its head has no check run and no status: say so, and treat local plain-jest results as the proxy.
- Why: #6660's head had never been through CI (0 check runs, 0 statuses).
- Source: #6660 ([6660-5b2f424])
