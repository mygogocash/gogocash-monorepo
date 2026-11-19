# Prove recorded step independence cheaply using jest --randomize --seed

- Lesson: Run `jest` 30 with `--randomize --seed=<N>` across multiple seeds through the session tool to verify recorded steps do not depend on execution order.
- Why: Running 3 seeds across 2 specs took about 10 s each on `#6802` and provided cheap proof of step independence.
- Source: #6802 (6802-e834c88)
