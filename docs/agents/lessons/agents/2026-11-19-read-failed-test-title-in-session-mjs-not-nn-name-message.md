# Read failed[].test in session.mjs instead of matching NN-name: in failure messages

- Lesson: In `session.mjs`, extract the failing recorded step from the Jest `test` field (`failed[i].test`) rather than regex-matching `"NN-name:"` inside failure messages.
- Why: The recorded harness puts the step name in the Jest test title rather than the failure message, leaving all 34 kills in `#6809` without a named step.
- Source: #6809 (6809-6855873)
