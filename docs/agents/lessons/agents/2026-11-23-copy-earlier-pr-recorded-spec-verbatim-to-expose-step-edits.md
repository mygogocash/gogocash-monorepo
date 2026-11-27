# Copy an earlier PR recorded spec byte for byte to prove a step was edited

- Lesson: To prove a recorded step was altered after an earlier PR, copy the earlier PR's spec byte for byte to a scratch spec beside the new one and run it against the moved code. Inspecting the spec diff alone cannot show what the edit masked.
- Why: In the #6891 review, running the earlier spec verbatim in a single 3-zone run isolated step 35 in under a minute.
- Source: #6891 (6891-10505fe.md), 23 Nov 2026
