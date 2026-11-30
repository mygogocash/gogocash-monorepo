# A recording Part cannot leave a service arm to the port contract

- Lesson: Record every arm of the service calls a Part will move in the recordings PR itself, money arms first. The store-neutral port contract that comes next pins what the adapter does with a row, not what the service decides, so an arm left "for the move's contract" stays unpinned through the move. In the PR body, list each arm with the step that answers it, or with the line and the reason no step can reach it.
- Why: #6905 first left these money arms for the move's contract: the replay and compensation path, the apply-time version-conflict and attribution checks, the in-transaction refresh recheck, the `acceptedAt` fallback, the lost state CAS and an invalid projection. The review (H5) found surviving money mutants, and store calls with no recording that Part 6 PR B must rewrite (the raw `countDocuments` and the replay `findOne`).
- Source: #6905
