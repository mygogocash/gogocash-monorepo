# Pin validator length bounds at the exact limit and shortest allowed input from both sides

- Lesson: Pin a validator length limit from both sides by testing the exact limit (such as 15 digits) and the shortest allowed input (1 character), and mutate each edge both ways.
- Why: On #6821, testing only a refused 16-digit input and an allowed 8-digit one left `{8,14}` alive (mutants X06 and X17 passed every step).
- Source: #6821 (6821-a621f2e)
