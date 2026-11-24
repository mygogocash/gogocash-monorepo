# Pin the SDK options the runner passes

- Lesson: Deep-equal buildSdkOptions except the function values, and assert the env keys, the ask rules, the checkout cwd, the turn cap and the budget the runner passes.
- Why: Dropping ask, widening tools, or mapping error_max_budget_usd and error_max_turns to PASS left every earlier test green and switched the path guard off. The tests sdk options match the pinned ask rules and blocks and the sdk env is only path plus the federation names fail if those fields drift.
- Source: #6969
