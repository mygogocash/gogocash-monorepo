# Mutate options such as maxTimeMS by 1 to prove command and call-shape pins

- Lesson: To prove an option like `maxTimeMS` is pinned when answers do not change, mutate its value by 1 (such as `5000` to `5001`); only exact-call text pins and recorded command comparisons kill it, whereas slow-view specs cannot.
- Why: In #6876, changing `maxTimeMS` to `5001` failed 1 fake exact-call pin, 8 MongoDB wire comparisons, and 28 recorded steps with every answer unchanged.
- Source: #6876 (6876-b2cfee7.md), 23 Nov 2026
