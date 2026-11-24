# A ledger takes its poster login from a real comment

- Lesson: Take the poster login from a real comment that poster made in this repo. On Depot CI, github.token posts as depot-code-access[bot], not github-actions[bot]. A test that builds its own bot comment only confirms its own premise.
- Why: The round 1 filter counted the wrong login, so no real verdict was counted and every spend cap failed open.
- Source: #6969
