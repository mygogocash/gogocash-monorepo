# Read a step if at the step's own key indent

- Lesson: Read a step's own `if:` at the step's key indent, including plain-scalar continuations. The first `if:` line in the step text may be under `with:` (an action input, so the step runs on every event), and a continued `|| github.event_name == 'workflow_dispatch'` folds into the expression.
- Why: #7023's binding review passed a restore whose `if:` had been moved under `with:`. The first pass missed a continued `workflow_dispatch` arm.
- Source: #7023 (`notes/reviews/7023-f5d514f.md`, `notes/reviews/7023-f5d514f-firstpass.md`)
