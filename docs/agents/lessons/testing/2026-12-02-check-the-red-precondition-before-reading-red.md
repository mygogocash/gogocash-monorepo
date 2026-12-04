# Check the RED precondition before reading a RED run

- Lesson: Before you read a RED run of a recorded spec, list the recording folder and confirm that it is absent. Move the folder out with `mv`. Do not delete it with `rm`, because `rm` can be refused. A record run never overwrites a file, so a `diff -r` determinism check also needs an empty folder before you run it.
- Why: The shell's working directory was inside the recording folder, so the safety check refused the `rm` and the folder stayed in place. The "RED" run then replayed the old recordings and passed 57 of 57. The second record run wrote nothing, so the determinism diff was empty but proved nothing. Only the step count showed the problem.
- Source: #6405 Part 22a, PR A
