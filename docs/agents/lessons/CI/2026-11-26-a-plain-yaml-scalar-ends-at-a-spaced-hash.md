# A plain YAML scalar ends at a spaced hash

- Lesson: To test whether a YAML comment stripper hides a command, put the ` #` inside a block scalar (`run: |`) or a quoted scalar. In a plain scalar YAML itself ends the value at ` #`, so `run: echo "warm #7011" && depot bake ...` hands the shell only `echo "warm`, and `depot bake` never runs.
- Why: #7034's first pass reported mutant O8 in the plain form as a survivor of the Depot build sweep. The `yaml` package (2.9.1) parses that value as `echo "warm`; the same line under `run: |`, or inside quotes, reaches the shell whole, and that form is the real gap (first pass F7).
- Source: #7034 first pass F7, mutant O8 (26 Nov 2026)
