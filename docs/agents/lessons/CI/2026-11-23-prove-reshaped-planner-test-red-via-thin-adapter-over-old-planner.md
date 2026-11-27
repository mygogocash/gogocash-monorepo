# Prove a reshaped planner repo test RED by adapting the old planner exports

- Lesson: When a reshaped planner renames exports or reason strings so new repo-level tests cannot load the old planner directly, run the unchanged test code against the old planner through a thin adapter mapping old exports and reason strings.
- Why: In #6871 round 1, adapting the old planner exports proved the unchanged head test RED with 85 misses in 85 folders.
- Source: #6871 (6871-7194c5e-r2.md), 23 Nov 2026
