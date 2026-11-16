# A quoted approval does not let a merge agent merge

- Lesson: Do not put the merge in a workflow stage whose brief only quotes an earlier approval. Stop the workflow at ready-to-merge and merge from the thread that holds the approval.
- Why: On 26 Oct 2026 a merge agent ran every check for #4083 (head pinned, mergeable, CI green) and then refused, because the workflow text carried no user authority. The day before, the same class of agent refused gated production steps when the approval arrived only as a quote.
- Source: #4083
