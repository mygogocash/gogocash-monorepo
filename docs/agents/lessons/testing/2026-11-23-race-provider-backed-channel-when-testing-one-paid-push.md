# Race a provider-backed channel rather than an in-app thread to test one paid push

- Lesson: A two-at-once race step on an in-app thread never calls an external provider, making `providerCalls` assertions vacuous; race a LINE thread when testing single-provider-call invariants.
- Why: In #6894 step 41, racing an in-app thread left `providerCalls` assertions untested because in-app threads skip provider dispatch.
- Source: #6894 (6894-51d0ba0.md), 23 Nov 2026
