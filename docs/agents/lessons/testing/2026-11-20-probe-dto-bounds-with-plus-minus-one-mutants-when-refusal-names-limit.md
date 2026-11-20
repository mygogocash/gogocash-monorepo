# Probe DTO bounds with +1/-1 mutants before requesting accepted-at-limit steps

- Lesson: A refusal step whose validation message includes the limit (such as 'must not be greater than 1000') already pins the bound from the refusal side; probe each DTO bound with `+1` and `-1` mutants before asking for accepted-at-limit steps.
- Why: On #6816, `@Max(999)` and `@MaxLength(79)` died on the 1001 and 81-character refusal steps with no accepted-at-limit update step.
- Source: #6816 (6816-7bc9f26)
