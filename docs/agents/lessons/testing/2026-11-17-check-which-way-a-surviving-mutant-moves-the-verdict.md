# Check which way a surviving mutant moves the verdict before writing its test

- Lesson: Before writing the test that kills a surviving mutant, run the original and the mutant side by side on many generated inputs and see which way the verdict moves. A mutant that only refuses more needs a legitimate input it wrongly refuses, not one more input it should refuse.
- Why: #6725's review described FP12 (`stripComments` ends a `--` comment only at a newline) as letting a `-- x\r` before `false` through the guard. On 804,466 generated inputs it let nothing through: the argument reader skips a leading comment first, so the mutant can only swallow more text. The test that kills it is a local `set_config` whose third argument is `false -- note\r OR true`.
- Source: #6725 fix round 1
