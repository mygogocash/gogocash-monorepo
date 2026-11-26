# Prove a new recorded step pins a decision with a mutant only that step sees

- Lesson: To prove a newly added recorded step pins a decision (such as `doc.$isDefault('field') ? [] : codesOf(doc)` for a schema-defaulted field), add a mutant that only the new step can see and require the suite to fail on that step alone (`f=1`).
- Why: On #6966 fix round 1, M35 failed only step 911, whereas M33 (`.lean()`) also failed seven older steps and could not isolate whether step 911 was needed.
- Source: #6966 (`notes/reviews/6966-55b207a.md`)
