# Inspect every recorded step status, output, and handler coverage against its named case

- Lesson: After recording, inspect every step's status, body, and effect against its name and PR claim, and run Babel coverage on controllers and services to verify each route handler ran, ensuring happy paths did not record DTO 400s, vacuous nulls, or earlier gate errors.
- Why: #6890 recorded two POST routes as 400s, #6893 steps 32 to 34 recorded vacuous outputs, and #6905 step 22 named "grace" actually answered `invalid_quest_score_window`.
- Source: #6890, #6893, #6905 (6890-14e96e0.md, 6893-1052c0b.md, 6905-9ed5ad0.md), 23 Nov 2026
