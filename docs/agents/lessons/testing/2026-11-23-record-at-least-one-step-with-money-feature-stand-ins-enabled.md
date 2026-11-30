# Record at least one step with feature stand-ins enabled on money paths

- Lesson: A stand-in that leaves a feature switched off (such as RevenueCat `enabled: false` or an FX provider always returning `null`) makes that feature's money path unreachable; record at least one step with it enabled.
- Why: #6901 could not reach the GoGoPass bonus ledger or the `spend_target` FX path because the stand-ins stayed disabled.
- Source: #6901 (6901-d421f7d.md), 23 Nov 2026
