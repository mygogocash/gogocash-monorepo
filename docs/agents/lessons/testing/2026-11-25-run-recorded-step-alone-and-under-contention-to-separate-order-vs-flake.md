# Run a suspect recorded step alone and under contention to tell order-dependency from flake

- Lesson: To distinguish an order-dependent recorded step from a flaky one, run the step alone and in repeated full runs under contention.
- Why: On `#7003`, `product-access` step 05 failed every solo run (cold pool) while passing 15 of 15 full runs, including 12 run four at a time.
- Source: #7003 (`notes/reviews/7003-2e3bb07.md`)
